# TaskFlow Project Management Tool

A full-stack collaborative project management app similar to Trello or Asana.

## Features

- Auth system with register and login
- Group projects with members
- Project board with task cards
- Task assignment, priority, status, due date, and descriptions
- Task comments for team communication
- Notifications
- Real-time updates using WebSockets
- JSON-backed backend storage with no external database needed

## Run

```bash
npm start
```

If `node` or `npm` is not on PATH in this Codex desktop environment, run:

```powershell
.\start-taskflow.ps1
```

Open `http://localhost:3000`.

Demo login:

```text
demo@taskflow.local
demo123
```

## Tech

- Node.js HTTP backend
- Built-in crypto password hashing
- Native browser frontend
- WebSockets implemented with Node's `upgrade` event
- JSON persistence in `data/db.json`
