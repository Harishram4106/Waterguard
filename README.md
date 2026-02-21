# WaterGuard IoT Dashboard

A real-time, interactive monitoring system for industrial water pipelines. Features a modern dark glassmorphism interface, localized physics-based simulation, and cloud synchronization.

## 🚀 Features

- **Live Pipeline Map**: Visualizes flow and pressure across multiple sectors with animated SVG connections.
- **Dynamic Sensor Management**: Add and remove sensors on-the-fly directly from the dashboard or sensor registry.
- **Real-Time Analytics**: Live charts for pressure, flow rates, and leak detection trends using Chart.js.
- **Cloud Sync (Supabase)**: Real-time data mirroring to a Supabase PostgreSQL backend for remote monitoring.
- **Local Persistence**: Powered by SQLite (`better-sqlite3`) for fast local performance and zero-config startup.
- **Emergency Systems**: One-click remote valve control and system-wide emergency shutoff.
- **Report Generation**: Export detailed system status reports in PDF or CSV format.

## 🛠️ Tech Stack

- **Frontend**: HTML5, Vanilla CSS3 (Custom Tokens), Vanilla JavaScript (ES6+)
- **Backend**: Node.js (Core HTTP module)
- **Database**: 
  - **Local**: SQLite (`pipeline.db`)
  - **Cloud**: Supabase (PostgreSQL)
- **Monitoring**: Custom-built Live Physics Simulation

## 🏁 Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) (v14+)
- [Supabase Account](https://supabase.com/) (Optional, for cloud sync)

### Installation

1. Clone the project or extract the files.
2. Install dependencies:
   ```bash
   npm install
   ```

### Setup Cloud Sync (Optional)

1. Create a new project in your [Supabase Dashboard](https://supabase.com/dashboard).
2. Run the SQL schema found in `supabase_schema.sql` in the Supabase SQL Editor.
3. Create a `.env` file in the root directory (refer to `.env.example`):
   ```env
   SUPABASE_URL=your_project_url
   SUPABASE_ANON_KEY=your_anon_key
   ```

### Running the Application

Start the local server:
```bash
npm start
```
The dashboard will be available at `http://localhost:5000`.

## 📂 Project Structure

- `server.js`: Core backend server and physics simulation engine.
- `database.js`: SQLite persistence layer and data seeding logic.
- `supabase-sync.js`: Asynchronous cloud synchronization module.
- `app.js`: Main frontend logic (UI updates, chart rendering, event handling).
- `index.html`: Dashboard structure and SVG pipeline map.
- `style.css`: Comprehensive design system and component styling.

## 🔐 Security & Resilience

- **Graceful Degradation**: If Supabase is unreachable, the system automatically falls back to local-only mode.
- **Data Integrity**: Local database uses WAL (Write-Ahead Logging) for safe concurrent operations.
- **Safety**: Emergency shutoff protocols are prioritized in the event-handling layer.

---
**WaterGuard IoT** — *Precision Monitoring. Total Control.*
