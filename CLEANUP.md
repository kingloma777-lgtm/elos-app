# Repo cleanup plan (phase 1)

Goal: clean code, clean files, clean organization, clean architecture for
the system (elos-app), landing + dashboard (temo-web).

## Keep
- elos-app/ owned code + vendor renderer + tests + tools + docs
- temo-web/ src + client + scripts + test + config (no secrets)
- AUDIT-VERIFY/parity-map.json + PARITY-MAP.md (official parity evidence)

## Delete-safe (generated / junk / evidence binaries)
- .local-run/ (141 files, 28MB), elos-app/artifacts/ (123, 10MB),
  elos-app/data/ (15, 18MB), temo-web/docs screenshots (67 png, 18MB),
  AUDIT*/ screenshots+logs+dbs, .freebuff/, _testtmp/, verify-s5.js

## Owner decision required (not deleted in phase 1)
- elos-full/ original source copies, ELOS_Data/ (incl. 70MB exe, data.rar,
  production db), ELOS_Backups/ (32 files, 78MB), ELOS-UI-REFERENCE/
  (567 files, 82MB), AUDIT* evidence folders, PHASE-*-REPORT.md files,
  temo-web/.env + temo-web/secrets/ tracked in git (rotate + history purge)

## Target architecture
elos-app/  src/{main,backend,owned-ui,renderer(vendor)} tests/ tools/ docs/
temo-web/  src/{routes,views,public} client/ scripts/ test/ docs/
root       README.md CLEANUP.md .gitignore only
