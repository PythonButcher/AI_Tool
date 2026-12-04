# Datastream

## Overview

Datastream is the platform hub. Open Devstream to upload, clean, analyze, visualize, and export datasets, work with AI Chat, or train models in ML Studio. Devstream uses React and Flask.

Open the app's default address for the Datastream hub or add `?app=devstream` to go directly to Devstream.

Features

File Upload: Supports CSV, Excel, and JSON file formats.

Data Cleaning: Remove null values, fill missing data, and standardize datasets.

Data Preview: View a snapshot of raw and cleaned data.

AI-Powered Insights: Uses OpenAI for dataset summaries and recommendations.

Drag-and-Drop Chart Builder: Users can assign fields to axes for chart generation.

Multiple Chart Types: Supports Bar, Line, Pie, Scatter, and Doughnut charts.

Export Options: Save cleaned data in CSV or Excel formats.

Project Structure

Frontend (React)

The frontend is built with React and Material-UI. Key components include:

MenuBar.jsx: Handles file uploads, statistics, and navigation.

SideBar.jsx: Provides buttons for data cleaning, visualization, and exporting.

CanvasContainer.jsx: Manages the layout for data preview, AI-generated charts, and manual chart creation.

DataVisualization.jsx: Displays available chart types for selection.

DatasetInfo.jsx: Fetches and displays dataset statistics.

FileUpload.jsx: Handles the file selection and upload process.

DragDrop.jsx: Enables drag-and-drop file upload.

DropZone.jsx: Drag-and-drop zones for selecting X and Y axes for charts.

FieldsPanel.jsx: Lists available dataset fields for chart configuration.

ChartComponent.jsx: Renders charts based on selected fields and AI recommendations.

AIChat.jsx: AI assistant for dataset insights and recommendations.

Backend (Flask)

The backend processes data uploads, cleaning, and AI interactions. Key routes include:

/api/upload (POST): Uploads datasets and processes them into Pandas DataFrames.

/api/numbers (GET): Provides dataset summary statistics.

/api/cleaning (POST): Performs data cleaning operations and returns a cleaned dataset.

/api/export (GET): Exports cleaned data in CSV or Excel formats.

/ai (POST): AI chat assistant for analyzing and summarizing datasets.

/ai_cmd (POST): AI-powered command execution for generating chart recommendations and dataset insights.

State Management

Managed via React’s useState and useContext with DataContext.jsx. Key states:

uploadedData: Stores the raw uploaded dataset.

cleanedData: Holds the cleaned dataset for export and visualization.

xAxis & yAxis: Stores selected fields for charting.

AI Integration

Uses OpenAI GPT-4 for AI-generated dataset insights and chart suggestions.

ai_logic.py handles AI commands such as:

/summary: Generates dataset summaries.

/insights: Extracts key trends from the dataset.

/charts: Recommends the best chart type based on dataset structure.

Natural Language Charting

For the AI chat to interpret visualization requests accurately, follow this structure when typing a query:

```
Chart: <Bar|Line|Pie|Doughnut|Scatter|Histogram>
Value: <numeric column or COUNT>
Dimension: <category or time column>
Filter: <column> <operator> <value>  # optional, repeatable
```

**Copy-ready example:** `Chart: Bar; Value: Revenue; Dimension: Region; Filter: Year = 2023`

Installation

Backend Setup (Flask)

cd backend
python -m venv venv
source venv/bin/activate  # Windows: venv\Scripts\activate
pip install -r requirements.txt
flask run

Frontend Setup (React)

cd frontend
npm install
npm start

### Run the local Datastream platform on Windows

From the repository root, activate the Python environment with `requirements.txt` installed. Install the frontend dependencies once with `npm.cmd --prefix frontend/frontend ci` and `npm.cmd --prefix publishing_portal ci`.

On the first run, generate the two test passwords and start the platform in the same PowerShell terminal.

```powershell
python -m backend.datastream_local --init
```

Save the printed `dev` and `user` passwords privately. The launcher uses the same settings on later runs. Start again with `python -m backend.datastream_local`, without `--init`. Keep the terminal open while you work. Ctrl+C stops its services.

To start just the Hub, run `python -m backend.datastream_local --hub-only`. Add `--init` if you are creating the accounts for the first time. The Hub handles sign-in with the same private account file while the other apps are stopped. If the Hub is already running in an old terminal, restart it to load the account handler.

Open [Datastream](http://localhost:3000/) in two separate browser profiles. Sign in from the landing page as `dev` in one profile and `user` in the other. Use the Hub links to open Devstream, Slipstream and the Publishing Portal. Keep `localhost` in the address so the apps share the account cookie within each profile.

Hub sign-in and sign-out work while the Hub is running. Each companion app needs its own service when opened. The developer sees all app cards. The reader gets a dedicated workspace with links to Slipstream and Publishing Portal.

The Reader Workspace tool dock includes **Working Notes**, **Follow-Up Tracker**, and a **Tool Directory** for finding tools and choosing what to pin. Notes, follow-ups, and dock preferences survive reloads in the same browser profile and are stored locally under the reader's account ID. Report Bookmarks, Variance Calculator, and Review Sign-Offs appear as upcoming tools.

On the signed-out landing, the optional **night snow** control is available in dark mode. The browser saves the preference and applies the effect on the signed-out landing.

- In Devstream, choose a saved dataset in **Data Hub** and select **Publish selected dataset**. Pick columns and, if needed, filter the rows. Review the snapshot and select **Approve and publish**.
- In Slipstream, open the **Data Table**, filter the rows you want and select **Publish selected rows**. Review the snapshot before publishing.
- In the reader profile, open **Publishing Portal** from the Hub and look under **Published reports**. Sign out from the Hub or Portal to end the shared session for that profile.

The launcher looks for Slipstream at `D:\Tool\gemini`. Use `--slipstream <path>` for another checkout or `--skip-slipstream` to run without it. Slipstream must have its local Python and Node dependencies installed. If an older local server occupies a port, close its terminal or use the matching `--hub-port`, `--portal-port`, `--publishing-port`, `--devstream-port` or `--slipstream-port` option. The launcher reports startup errors in the private `Datastream\PublishingPortal\logs` folder under `%LOCALAPPDATA%`.

With Chrome installed, run `python tests/run_datastream_platform_browser.py` to repeat the browser check with disposable accounts and data. Add `--hub-only` to check both roles with the companion services stopped.

### Open Slipstream by itself

Run `gemini/Launch-Slipstream-Desktop.cmd` from the Slipstream checkout on the same computer. To open it from Datastream, start the Hub with the launcher above, sign in, and select **Open local Slipstream**.

Slipstream opens in the current tab. Use **Datastream** in Slipstream's header to return to the hub, or use the browser's Back button. Save any Devstream work you want to reopen before leaving through Slipstream. Use the platform launcher above when testing shared sign-in and publishing.

To compare a ledger, review the original in Slipstream's Data Table and clear filters before exporting the full CSV. Upload the CSV as working data in Devstream and compare the row count and signed sum with the source. If a transaction needs investigation, copy its ID back into Slipstream's Data Table filter and select the matching row to inspect the source. The CSV is a separate copy of the rows.

Usage

Upload a dataset via drag-and-drop or file selection.

Preview and clean data using the SideBar tools.

Generate charts manually or let AI recommend the best type.

Download cleaned data in CSV or Excel formats.

Roadmap

Improve AI-generated insights.

Custom styling options for charts.

Database integration for large-scale data processing.

Contributors

Project Lead: PythonButcher

Technologies Used: React, Flask, Pandas, Chart.js, Material-UI, OpenAI API.

License

This project is licensed under the MIT License.

