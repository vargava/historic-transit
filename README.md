# Key System Transit

A modern transit-app reimagining of Oakland/East Bay's historic **Key
System** streetcar network (1903–1948, peak service 1920s–30s), rendered
alongside today's BART and AC Transit as toggleable network layers, with
mocked vehicles animated along schedules synthesized from historical
timetables.

See [`CLAUDE.md`](./CLAUDE.md) for the full project vision and decisions,
and [`FOLLOWUPS.md`](./FOLLOWUPS.md) for the current backlog.

## Development

Everything runs in Docker — no local Node/npm install required.

```bash
docker compose up app
```

Then open http://localhost:5173.

## Deployment

Pushes to `main` build and deploy automatically to GitHub Pages via
`.github/workflows/deploy.yml`.
