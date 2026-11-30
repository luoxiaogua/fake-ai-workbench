# FAKE AI Workbench

A local-first AI workbench with a Node API, Python static launcher, Electron shell, MausBot and an optional DSH engine.

## Run from source

The portable release ships `runtime/`, `tooling/`, `desktop/electron/` and an empty `data/` directory. They are intentionally excluded from this repository.

See `README-PORTABLE.md` for the release layout. To build a portable copy:

1. Prepare Node, Python and Electron runtimes under `runtime/` and `desktop/electron/`.
2. Install the MausBot runtime under `tooling/mausbot/`.
3. Keep `data/` empty; the API creates its token and databases on first run.
4. Launch `Start FAKE.cmd`.

No API keys or user data are included in this repository. Configure providers in the app after first launch.

## Security

Never commit `.env`, API keys, database files, browser profiles or logs. Use your own provider credentials and keep the service bound to localhost.
