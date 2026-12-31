import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePropertyKey } from '../utils/parse.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(__dirname, 'auctions.sqlite'));

db.exec(`
  CREATE TABLE IF NOT EXISTS auctions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    auction_id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    catastral_unit TEXT,
    starting_price INTEGER NOT NULL,
    time_left TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    ended_at TEXT,
    ends_at TEXT,
    outcome TEXT,
    phase TEXT NOT NULL DEFAULT 'active'
  );

  CREATE TABLE IF NOT EXISTS price_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    auction_id INTEGER NOT NULL REFERENCES auctions(id),
    price INTEGER NOT NULL,
    scraped_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS auction_details (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    auction_id INTEGER NOT NULL UNIQUE REFERENCES auctions(id),
    address TEXT,
    city TEXT,
    deposit TEXT,
    current_price TEXT,
    status TEXT,
    registration_start TEXT,
    registration_end TEXT,
    auction_start TEXT,
    auction_end TEXT,
    announcement_header TEXT,
    announcement_date TEXT,
    announcement_body TEXT,
    announcement_menetluse_nr TEXT,
    announcement_provider TEXT,
    announcement_publisher TEXT,
    announcement_number TEXT,
    scraped_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS auction_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    auction_id INTEGER NOT NULL REFERENCES auctions(id),
    source_url TEXT NOT NULL,
    local_path TEXT NOT NULL,
    sort_order INTEGER NOT NULL,
    downloaded_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_auction_images_auction ON auction_images(auction_id, sort_order);

  CREATE TABLE IF NOT EXISTS favorites (
    auction_id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cadastral_locations (
    unit TEXT PRIMARY KEY,
    lat REAL NOT NULL,
    lon REAL NOT NULL
  );
`);

const auctionColumns = db.prepare('PRAGMA table_info(auctions)').all();
if (!auctionColumns.some((c) => c.name === 'ends_at')) {
  db.exec('ALTER TABLE auctions ADD COLUMN ends_at TEXT');
}

const auctionDetailColumns = db.prepare('PRAGMA table_info(auction_details)').all();
if (!auctionDetailColumns.some((c) => c.name === 'status')) {
  db.exec('ALTER TABLE auction_details ADD COLUMN status TEXT');
}

if (!auctionColumns.some((c) => c.name === 'outcome')) {
  db.exec('ALTER TABLE auctions ADD COLUMN outcome TEXT');
}

if (!auctionColumns.some((c) => c.name === 'phase')) {
  db.exec(`ALTER TABLE auctions ADD COLUMN phase TEXT NOT NULL DEFAULT 'active'`);
}

// superseded by property_key (registry number with an address fallback)
if (auctionDetailColumns.some((c) => c.name === 'registry_number')) {
  db.exec('DROP INDEX IF EXISTS idx_auction_details_registry_number');
  db.exec('ALTER TABLE auction_details DROP COLUMN registry_number');
}

if (!auctionDetailColumns.some((c) => c.name === 'property_key')) {
  db.exec('ALTER TABLE auction_details ADD COLUMN property_key TEXT');
  const setPropertyKey = db.prepare('UPDATE auction_details SET property_key = ? WHERE id = ?');
  db.exec('BEGIN');
  for (const row of db.prepare('SELECT id, announcement_body, address, city FROM auction_details').all()) {
    setPropertyKey.run(parsePropertyKey({ body: row.announcement_body, address: row.address, city: row.city }), row.id);
  }
  db.exec('COMMIT');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_auction_details_property_key ON auction_details(property_key)');

export default db;
