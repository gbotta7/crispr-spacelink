#!/usr/bin/env bash
set -euo pipefail

# --- Adjust these paths ---
BACKEND_DIR="/hlilab/gianfranco/crispr-spacelink/app/backend"
FRONTEND_DIR="/hlilab/gianfranco/crispr-spacelink/app/frontend"
DB_PATH="/hlilab/gianfranco/crispr-spacelink/db/workflow/results/db/crispr-spacelink.db"

pids=()

cleanup() {
  echo
  echo "Shutting down..."
  for pid in "${pids[@]:-}"; do
    # kill the whole process group at every ctrl+c or term
    kill -- -"$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# --- Process 1: backend ---
(
  cd "$BACKEND_DIR"
  # python3 -m venv venv
  # pip install -r requirements.txt
  source venv/bin/activate
  export PANBAC_MAIN_DB_PATH="$DB_PATH"
  export PANBAC_CORS_ORIGINS="http://localhost:3000"
  exec uvicorn app.main:app --reload --port 8000
) &
pids+=($!)

# --- Precompute layouts, then process 2: frontend ---
(
  cd "$FRONTEND_DIR"
  # npm install
  echo "Waiting for backend to listen..."
  for i in $(seq 1 120); do
    if curl -sf -o /dev/null http://127.0.0.1:8000/docs; then
      echo "Backend is up."
      break
    fi
    sleep 20
  done
  npm run precompute-layouts
  BACKEND_URL=http://localhost:8000 exec npm run dev
) &
pids+=($!)

# Exit when either process dies (the trap then stops the other)
wait -n