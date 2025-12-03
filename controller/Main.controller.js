sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/m/Column",
    "sap/m/Text",
    "sap/m/ColumnListItem",
    "sap/m/MessageToast",
    "sap/viz/ui5/controls/VizFrame",
    "sap/viz/ui5/data/FlattenedDataset",
    "sap/viz/ui5/controls/common/feeds/FeedItem"
], function (Controller, JSONModel, Column, Text, ColumnListItem, MessageToast, VizFrame, FlattenedDataset, FeedItem) {
    "use strict";

    return Controller.extend("dm_usage_analytics.controller.Main", {

        /**
         * Lifecycle hook for initialization.
         * Sets up the main JSON model and fetches initial data.
         */
        onInit: function () {
            this.getView().setModel(new JSONModel({
                files: [],
                selectedDataSource: null,
                currentData: [],
                projectStats: { totalLines: 0, fileCount: 0, effort: "6 hours" }
            }));
            this.fetchFileList();
            this.fetchProjectStats();
        },

        /**
         * Fetches project statistics (LOC, file count) from the backend.
         */
        fetchProjectStats: async function () {
            try {
                var response = await fetch("http://localhost:3000/api/project-stats");
                var stats = await response.json();
                // Preserve static effort
                stats.effort = "6 hours";
                this.getView().getModel().setProperty("/projectStats", stats);
            } catch (e) {
                console.error("Failed to fetch project stats", e);
            }
        },

        /**
         * Fetches the list of available CSV files from the backend.
         * Automatically loads the first file if available.
         */
        fetchFileList: async function () {
            try {
                var response = await fetch("http://localhost:3000/api/files");
                var files = await response.json();
                this.getView().getModel().setProperty("/files", files);

                // Select first file by default and generate dashboard
                if (files && files.length > 0) {
                    var sFirstFile = files[0].name;
                    this.loadDataSource(sFirstFile);
                    this.generateDashboard(sFirstFile);
                }
            } catch (e) {
                console.error("Failed to fetch file list", e);
            }
        },

        /**
         * Event handler for data source selection in the list.
         * @param {sap.ui.base.Event} oEvent 
         */
        onDataSourceSelect: function (oEvent) {
            var oItem = oEvent.getParameter("listItem");
            var sFileName = oItem.data("key");
            this.loadDataSource(sFileName);
        },

        /**
         * Loads a specific CSV data source and updates the table.
         * @param {string} sFileName - The name of the file to load.
         */
        loadDataSource: async function (sFileName) {
            var oModel = this.getView().getModel();
            oModel.setProperty("/selectedDataSource", sFileName);

            // Fetch and display data
            try {
                var response = await fetch("/data/" + sFileName);
                var csvText = await response.text();
                var data = this.parseCSV(csvText);

                oModel.setProperty("/currentData", data);

                // Dynamic Table Generation
                this.buildDynamicTable(data);

            } catch (e) {
                console.error("Failed to load CSV", e);
                var oBundle = this.getView().getModel("i18n").getResourceBundle();
                MessageToast.show(oBundle.getText("msgNoData"));
            }
        },

        /**
         * Dynamically builds the table columns based on data keys.
         * @param {Array} data - The data array.
         */
        buildDynamicTable: function (data) {
            if (!data || data.length === 0) return;

            var oTable = this.byId("idIconTabBar").getItems()[1].getContent()[0].getContent()[1].getItems()[1];

            oTable.destroyColumns();
            oTable.unbindItems();

            // Get keys from the first data object
            var aKeys = Object.keys(data[0]).filter(k => k !== "RecordCount");

            // Add Columns
            aKeys.forEach(function (key) {
                oTable.addColumn(new Column({
                    header: new Text({ text: key })
                }));
            });

            // Bind Items
            oTable.bindItems({
                path: "/currentData",
                template: new ColumnListItem({
                    cells: aKeys.map(function (key) {
                        return new Text({ text: "{" + key + "}" });
                    })
                })
            });
        },

        /**
         * Event handler for file selection in FileUploader.
         * Automatically triggers upload.
         * @param {sap.ui.base.Event} oEvent 
         */
        onFileSelected: function (oEvent) {
            var oFileUploader = oEvent.getSource();
            if (oFileUploader.getValue()) {
                oFileUploader.upload();
            }
        },

        /**
         * Event handler for upload completion.
         * Refreshes file list and triggers dashboard generation.
         * @param {sap.ui.base.Event} oEvent 
         */
        onUploadComplete: function (oEvent) {
            var sResponse = oEvent.getParameter("responseRaw") || oEvent.getParameter("response");
            var oBundle = this.getView().getModel("i18n").getResourceBundle();

            if (sResponse) {
                MessageToast.show(oBundle.getText("msgUploadSuccess"));
                this.fetchFileList();

                // Trigger Auto-Dashboard Generation
                var oFileUploader = this.byId("fileUploader");
                var sFileName = oFileUploader.getValue();
                if (sFileName) {
                    this.generateDashboard(sFileName);
                }
            } else {
                MessageToast.show(oBundle.getText("msgUploadFailed"));
            }
        },

        /**
         * Generates an AI-powered dashboard chart for the given file.
         * @param {string} sFileName - The file to analyze.
         */
        generateDashboard: async function (sFileName) {
            var oView = this.getView();
            var oContainer = this.byId("dynamicChartsContainer");
            var oBundle = oView.getModel("i18n").getResourceBundle();

            // Remove initial placeholder text if it exists
            var aItems = oContainer.getItems();
            if (aItems.length === 1 && aItems[0] instanceof Text && aItems[0].getText().startsWith("Upload")) {
                oContainer.removeAllItems();
            }

            oContainer.setBusy(true);

            try {
                // 1. Fetch Data
                var response = await fetch("/data/" + sFileName);
                var csvText = await response.text();
                var data = this.parseCSV(csvText);

                if (!data || data.length === 0) throw new Error("Empty data");

                // 2. Ask Gemini for Chart Config
                var sampleData = data.slice(0, 5); // Send first 5 rows as sample
                var prompt = `
                    You are a data visualization expert. Suggest a SAPUI5 VizFrame chart configuration for this data.
                    Data Sample: ${JSON.stringify(sampleData)}
                    
                    Return ONLY a valid JSON object. Do not include any markdown formatting, code blocks, or conversational text.
                    The JSON must have this exact structure:
                    {
                        "chartType": "column" or "bar" or "line" or "pie",
                        "title": "Chart Title",
                        "dimensions": ["ColumnName"],
                        "measures": ["ColumnName"]
                    }
                    Choose the most interesting numerical metric for measure (which will be SUMMED) and categorical for dimension.
                    NOTE: A field "RecordCount" (value=1) has been added to the data. Use "RecordCount" as the measure if you want to show the frequency/count of the dimension (e.g., Number of Users per Region).
                `;

                var aiResponse = await fetch("http://localhost:3000/api/analyze", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ prompt: prompt })
                });

                if (!aiResponse.ok) {
                    throw new Error("AI Analysis request failed: " + aiResponse.statusText);
                }

                var aiData = await aiResponse.json();

                if (!aiData.analysis) {
                    throw new Error("No analysis received from AI");
                }

                // Robust JSON Extraction
                var jsonMatch = aiData.analysis.match(/\{[\s\S]*\}/);
                if (!jsonMatch) {
                    throw new Error("Could not find JSON in AI response: " + aiData.analysis);
                }

                var config = JSON.parse(jsonMatch[0]);

                // 3. Create Chart Section
                var oSection = new sap.m.VBox({
                    class: "sapUiMediumMarginTop",
                    items: [
                        new sap.m.Title({ text: "Analysis: " + sFileName + " - " + config.title, level: "H3", class: "sapUiSmallMarginBottom" })
                    ]
                });

                // Tag the section with the filename so we can remove it later
                oSection.addCustomData(new sap.ui.core.CustomData({
                    key: "fileName",
                    value: sFileName
                }));

                var oDataset = new FlattenedDataset({
                    dimensions: config.dimensions.map(d => ({ name: d, value: "{" + d.replace(/[^a-zA-Z0-9]/g, "_") + "}" })),
                    measures: config.measures.map(m => ({ name: m, value: "{" + m.replace(/[^a-zA-Z0-9]/g, "_") + "}" })),
                    data: { path: "/" }
                });

                var oVizFrame = new VizFrame({
                    width: "100%",
                    height: "400px",
                    uiConfig: { applicationSet: "fiori" },
                    vizType: config.chartType
                });

                oVizFrame.setDataset(oDataset);
                oVizFrame.setModel(new JSONModel(data));

                oVizFrame.setVizProperties({
                    title: { visible: false }, // Title is in the section header
                    plotArea: { dataLabel: { visible: true } }
                });

                var feedValueAxis = new FeedItem({
                    "uid": (config.chartType === "pie" || config.chartType === "donut") ? "size" : "valueAxis",
                    "type": "Measure",
                    "values": config.measures
                });

                var feedCategoryAxis = new FeedItem({
                    "uid": (config.chartType === "pie" || config.chartType === "donut") ? "color" : "categoryAxis",
                    "type": "Dimension",
                    "values": config.dimensions
                });

                oVizFrame.addFeed(feedValueAxis);
                oVizFrame.addFeed(feedCategoryAxis);

                oSection.addItem(oVizFrame);

                // Add System Prompt Panel (Debug)
                var oPromptTextArea = new sap.m.TextArea({
                    width: "100%",
                    rows: 6,
                    editable: false
                });
                // Use setValue to avoid binding syntax parsing if the prompt starts with {
                oPromptTextArea.setValue(aiData.generatedPrompt);

                var oPromptPanel = new sap.m.Panel({
                    headerText: oBundle.getText("panelSystemPrompt"),
                    expandable: true,
                    expanded: false,
                    width: "auto",
                    class: "sapUiSmallMarginTop",
                    content: [oPromptTextArea]
                });
                oSection.addItem(oPromptPanel);

                oContainer.addItem(oSection);

                // Switch to Dashboard tab
                this.byId("idIconTabBar").setSelectedKey("dashboard");

            } catch (e) {
                console.error("Dashboard Generation Failed", e);
                MessageToast.show(oBundle.getText("msgAnalysisFailed"));
            } finally {
                oContainer.setBusy(false);
            }
        },

        /**
         * Event handler for deleting a file.
         */
        onDeletePress: async function () {
            var sFileName = this.getView().getModel().getProperty("/selectedDataSource");
            var oBundle = this.getView().getModel("i18n").getResourceBundle();

            if (!sFileName) return;

            if (!confirm(oBundle.getText("msgConfirmDelete", [sFileName]))) {
                return;
            }

            try {
                var response = await fetch("/api/files/" + sFileName, {
                    method: "DELETE"
                });

                if (response.ok) {
                    MessageToast.show(oBundle.getText("msgDeleteSuccess"));

                    // Remove from Dashboard
                    this.removeDashboardChart(sFileName);

                    // Clear selection and refresh list
                    this.getView().getModel().setProperty("/selectedDataSource", null);
                    this.getView().getModel().setProperty("/currentData", []);
                    this.fetchFileList();
                    this.fetchProjectStats(); // Update stats too
                } else {
                    MessageToast.show(oBundle.getText("msgDeleteFailed"));
                }
            } catch (e) {
                console.error("Delete failed", e);
                MessageToast.show(oBundle.getText("msgErrorDelete"));
            }
        },

        /**
         * Removes a chart section from the dashboard.
         * @param {string} sFileName - The filename associated with the chart.
         */
        removeDashboardChart: function (sFileName) {
            var oContainer = this.byId("dynamicChartsContainer");
            var aItems = oContainer.getItems();

            // Iterate backwards to safely remove items
            for (var i = aItems.length - 1; i >= 0; i--) {
                var oItem = aItems[i];
                // Check custom data
                var sItemFileName = oItem.data("fileName");
                if (sItemFileName === sFileName) {
                    oContainer.removeItem(oItem);
                    oItem.destroy(); // Clean up
                }
            }
        },

        /**
         * Event handler for downloading a file.
         */
        onDownloadPress: function () {
            var sFileName = this.getView().getModel().getProperty("/selectedDataSource");
            if (sFileName) {
                window.open("/data/" + sFileName, "_blank");
            }
        },

        /**
         * Event handler for AI Analysis.
         */
        onAnalyzePress: async function () {
            var oView = this.getView();
            var oModel = oView.getModel();
            var oBundle = oView.getModel("i18n").getResourceBundle();
            var sPrompt = oView.byId("aiPrompt").getValue();

            if (!sPrompt) {
                MessageToast.show(oBundle.getText("msgEnterQuestion"));
                return;
            }

            oView.setBusy(true);
            oModel.setProperty("/aiAnalysisResult", oBundle.getText("msgAnalyzing"));

            try {
                var response = await fetch("http://localhost:3000/api/analyze", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({ prompt: sPrompt })
                });

                if (!response.ok) {
                    throw new Error("Analysis failed");
                }

                var data = await response.json();

                var sHtml = data.analysis
                    .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
                    .replace(/\n/g, "<br/>");

                oModel.setProperty("/aiAnalysisResult", sHtml);
                oModel.setProperty("/aiGeneratedPrompt", data.generatedPrompt);

            } catch (error) {
                console.error("Analysis Error:", error);
                oModel.setProperty("/aiAnalysisResult", "Error: " + error.message);
                MessageToast.show(oBundle.getText("msgAnalysisFailed"));
            } finally {
                oView.setBusy(false);
            }
        },

        /**
         * Event handler for clicking a sample prompt.
         * Populates the AI Prompt TextArea.
         * @param {sap.ui.base.Event} oEvent 
         */
        onSamplePromptPress: function (oEvent) {
            var sText = oEvent.getSource().getText();
            this.getView().byId("aiPrompt").setValue(sText);
        },

        /**
         * Parses CSV text into a JSON array.
         * @param {string} csvText - The CSV content.
         * @returns {Array} The parsed data.
         */
        parseCSV: function (csvText) {
            var lines = csvText.split("\n");
            var result = [];
            var headers = lines[0].split(",").map(h => h.trim());

            // Create safe keys for binding (replace non-alphanumeric with _)
            var headerMap = headers.map(function (h) {
                return {
                    original: h,
                    safe: h.replace(/[^a-zA-Z0-9]/g, "_")
                };
            });

            for (var i = 1; i < lines.length; i++) {
                if (!lines[i].trim()) continue;
                var obj = {};
                var currentline = lines[i].split(",");

                // Handle potential mismatch in columns
                for (var j = 0; j < headers.length; j++) {
                    var val = currentline[j] ? currentline[j].trim() : "";
                    // Try to convert to number if possible
                    if (val !== "" && !isNaN(val)) {
                        val = parseFloat(val);
                    }
                    // Use safe key
                    obj[headerMap[j].safe] = val;
                }
                // Add synthetic count field
                obj["RecordCount"] = 1;

                result.push(obj);
            }

            // Populate Columns Model for Chart Builder
            if (headers.length > 0) {
                var columns = headerMap.map(function (h) {
                    return { id: h.safe, name: h.original };
                });
                columns.push({ id: "RecordCount", name: "Record Count" });
                this.getView().getModel().setProperty("/columns", columns);
            }

            return result;
        },

        /**
         * Event handler for file selection in Chart Builder.
         * @param {sap.ui.base.Event} oEvent 
         */
        onChartBuilderFileSelect: async function (oEvent) {
            var sFileName = oEvent.getParameter("selectedItem").getKey();
            if (!sFileName) return;

            try {
                var response = await fetch("/data/" + sFileName);
                var csvText = await response.text();
                var data = this.parseCSV(csvText);

                // Store this specific data for the chart builder
                this.getView().getModel().setProperty("/chartBuilderData", data);

            } catch (e) {
                console.error("Failed to load CSV for Chart Builder", e);
                var oBundle = this.getView().getModel("i18n").getResourceBundle();
                MessageToast.show(oBundle.getText("msgNoData"));
            }
        },

        /**
         * Creates a custom chart based on user selection.
         */
        onCreateCustomChart: function () {
            var oView = this.getView();
            var oBundle = oView.getModel("i18n").getResourceBundle();
            var sDim = oView.byId("cbDimension").getSelectedKey();
            var sMeas = oView.byId("cbMeasure").getSelectedKey();
            var sAgg = oView.byId("cbAggregation").getSelectedKey();
            var sType = oView.byId("cbChartType").getSelectedKey();
            var oContainer = oView.byId("customChartContainer");

            // Use the data specifically loaded for chart builder, or fall back to currentData if not set (legacy)
            var sDataPath = "/chartBuilderData";
            var data = oView.getModel().getProperty(sDataPath);

            if (!data || data.length === 0) {
                // Fallback to currentData if chartBuilderData is empty
                sDataPath = "/currentData";
                data = oView.getModel().getProperty(sDataPath);
            }

            console.log("Creating Chart with Data Path:", sDataPath);
            if (data && data.length > 0) {
                console.log("First Row Data:", JSON.stringify(data[0]));
            }

            if (!sDim || !sType) {
                MessageToast.show(oBundle.getText("msgSelectParams"));
                return;
            }

            // If Aggregation is SUM, we need a Measure. If COUNT, we don't strictly need one (we use Record Count).
            if (sAgg === "SUM" && !sMeas) {
                MessageToast.show(oBundle.getText("msgSelectMeasure"));
                return;
            }

            if (!data || data.length === 0) {
                MessageToast.show(oBundle.getText("msgNoData"));
                return;
            }

            oContainer.destroyItems();

            // Determine Measure Field and Label based on Aggregation
            var sMeasureField = sMeas;
            var sMeasureLabel = sMeas;

            if (sAgg === "COUNT") {
                sMeasureField = "RecordCount";
                sMeasureLabel = "Count of " + sDim;
            }

            // Use fixed names for the VizFrame internal definitions to avoid "Invalid parameter" errors
            // caused by special characters in column names.
            var sFixedDimName = "Dimension";
            var sFixedMeasName = "Measure";

            var oDataset = new FlattenedDataset({
                dimensions: [{ name: sFixedDimName, value: "{" + sDim + "}" }],
                measures: [{ name: sFixedMeasName, value: "{" + sMeasureField + "}" }],
                data: { path: sDataPath }
            });

            var oVizFrame = new VizFrame({
                id: "customVizFrame_" + new Date().getTime(), // Unique ID
                width: "100%",
                height: "400px", // Fixed height to prevent collapse
                vizType: sType
            });

            oVizFrame.setDataset(oDataset);
            oVizFrame.setModel(oView.getModel());

            oVizFrame.setVizProperties({
                title: { visible: true, text: sMeasureLabel + " by " + sDim },
                plotArea: { dataLabel: { visible: true } }
            });

            // Determine Feed UIDs based on Chart Type
            var uidValue = "valueAxis";
            var uidCategory = "categoryAxis";

            if (sType === "pie" || sType === "donut") {
                uidValue = "size";
                uidCategory = "color";
            }

            var feedValueAxis = new FeedItem({
                "uid": uidValue,
                "type": "Measure",
                "values": [sFixedMeasName]
            });

            var feedCategoryAxis = new FeedItem({
                "uid": uidCategory,
                "type": "Dimension",
                "values": [sFixedDimName]
            });

            oVizFrame.addFeed(feedValueAxis);
            oVizFrame.addFeed(feedCategoryAxis);

            oContainer.addItem(oVizFrame);
            MessageToast.show(oBundle.getText("msgChartCreated"));
        }
    });
});
