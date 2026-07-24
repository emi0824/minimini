const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, 'data.json');
const BACKUP_DIR = process.env.GANGWA_BACKUP_DIR || path.join(__dirname, 'backups');
const RETENTION_DAYS = Number(process.env.GANGWA_BACKUP_RETENTION_DAYS || 30);
const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;

const timestamp = (date = new Date()) => (
  date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
);

const main = () => {
  const raw = fs.readFileSync(DATA_FILE, 'utf8');
  JSON.parse(raw);
  fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });

  const backupPath = path.join(BACKUP_DIR, `data-${timestamp()}.json`);
  fs.writeFileSync(backupPath, raw, { encoding: 'utf8', flag: 'wx', mode: 0o600 });

  const cutoff = Date.now() - RETENTION_MS;
  fs.readdirSync(BACKUP_DIR, { withFileTypes: true }).forEach((entry) => {
    if (!entry.isFile() || !/^data-\d{8}T\d{6}Z\.json$/.test(entry.name)) return;
    const filePath = path.join(BACKUP_DIR, entry.name);
    if (fs.statSync(filePath).mtimeMs < cutoff) fs.unlinkSync(filePath);
  });

  console.log(`Backup created: ${backupPath}`);
};

try {
  main();
} catch (error) {
  console.error(`Backup failed: ${error.message || error}`);
  process.exitCode = 1;
}
