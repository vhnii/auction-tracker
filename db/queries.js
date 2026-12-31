import db from './db.js';
import { parsePrice, parseDurationMs, parsePropertyKey } from '../utils/parse.js';

const getAuctionStmt = db.prepare('SELECT * FROM auctions WHERE auction_id = ?');

const insertAuctionStmt = db.prepare(`
  INSERT INTO auctions (auction_id, title, url, catastral_unit, starting_price, time_left, first_seen_at, last_seen_at, ends_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const touchAuctionStmt = db.prepare(`
  UPDATE auctions SET title = ?, url = ?, catastral_unit = ?, time_left = ?, last_seen_at = ?, ends_at = ?, ended_at = NULL, outcome = NULL, phase = 'active'
  WHERE auction_id = ?
`);

const insertUpcomingAuctionStmt = db.prepare(`
  INSERT INTO auctions (auction_id, title, url, catastral_unit, starting_price, time_left, first_seen_at, last_seen_at, phase)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'registration')
`);

const touchUpcomingAuctionStmt = db.prepare(`
  UPDATE auctions SET title = ?, url = ?, catastral_unit = ?, time_left = ?, last_seen_at = ?, ended_at = NULL, outcome = NULL
  WHERE auction_id = ? AND phase = 'registration'
`);

const latestSnapshotStmt = db.prepare(`
  SELECT price FROM price_history WHERE auction_id = ? ORDER BY scraped_at DESC LIMIT 1
`);

const insertSnapshotStmt = db.prepare(`
  INSERT INTO price_history (auction_id, price, scraped_at) VALUES (?, ?, ?)
`);

const activeAuctionIdsStmt = db.prepare(`SELECT id, auction_id FROM auctions WHERE ended_at IS NULL AND phase = 'active'`);
const registrationAuctionIdsStmt = db.prepare(`SELECT id, auction_id FROM auctions WHERE ended_at IS NULL AND phase = 'registration'`);

const endAuctionStmt = db.prepare(`UPDATE auctions SET ended_at = ? WHERE id = ?`);

const auctionsByStatusStmt = {
  active: db.prepare(`
    SELECT a.auction_id, a.title, a.url, a.catastral_unit, a.starting_price, a.time_left, a.ended_at, a.ends_at, a.outcome, a.phase,
      (SELECT local_path FROM auction_images i WHERE i.auction_id = a.id ORDER BY sort_order LIMIT 1) AS thumbnail,
      (SELECT price FROM price_history p WHERE p.auction_id = a.id ORDER BY scraped_at DESC LIMIT 1) AS latest_price
    FROM auctions a
    WHERE a.ended_at IS NULL AND a.phase = 'active'
    ORDER BY a.last_seen_at DESC
  `),
  ended: db.prepare(`
    SELECT a.auction_id, a.title, a.url, a.catastral_unit, a.starting_price, a.time_left, a.ended_at, a.ends_at, a.outcome, a.phase,
      (SELECT local_path FROM auction_images i WHERE i.auction_id = a.id ORDER BY sort_order LIMIT 1) AS thumbnail,
      (SELECT price FROM price_history p WHERE p.auction_id = a.id ORDER BY scraped_at DESC LIMIT 1) AS latest_price
    FROM auctions a
    WHERE a.ended_at IS NOT NULL
    ORDER BY a.ended_at DESC
  `),
  upcoming: db.prepare(`
    SELECT a.auction_id, a.title, a.url, a.catastral_unit, a.starting_price, a.time_left, a.ended_at, a.ends_at, a.outcome, a.phase,
      (SELECT local_path FROM auction_images i WHERE i.auction_id = a.id ORDER BY sort_order LIMIT 1) AS thumbnail,
      (SELECT price FROM price_history p WHERE p.auction_id = a.id ORDER BY scraped_at DESC LIMIT 1) AS latest_price
    FROM auctions a
    WHERE a.ended_at IS NULL AND a.phase = 'registration'
    ORDER BY a.last_seen_at DESC
  `),
  all: db.prepare(`
    SELECT a.auction_id, a.title, a.url, a.catastral_unit, a.starting_price, a.time_left, a.ended_at, a.ends_at, a.outcome, a.phase,
      (SELECT local_path FROM auction_images i WHERE i.auction_id = a.id ORDER BY sort_order LIMIT 1) AS thumbnail,
      (SELECT price FROM price_history p WHERE p.auction_id = a.id ORDER BY scraped_at DESC LIMIT 1) AS latest_price
    FROM auctions a
    ORDER BY a.last_seen_at DESC
  `),
  favorites: db.prepare(`
    SELECT a.auction_id, a.title, a.url, a.catastral_unit, a.starting_price, a.time_left, a.ended_at, a.ends_at, a.outcome, a.phase,
      (SELECT local_path FROM auction_images i WHERE i.auction_id = a.id ORDER BY sort_order LIMIT 1) AS thumbnail,
      (SELECT price FROM price_history p WHERE p.auction_id = a.id ORDER BY scraped_at DESC LIMIT 1) AS latest_price
    FROM auctions a
    JOIN favorites f ON f.auction_id = a.auction_id
    ORDER BY f.created_at DESC
  `),
};

const favoriteIdsStmt = db.prepare('SELECT auction_id FROM favorites');
const addFavoriteStmt = db.prepare('INSERT OR IGNORE INTO favorites (auction_id, created_at) VALUES (?, ?)');
const removeFavoriteStmt = db.prepare('DELETE FROM favorites WHERE auction_id = ?');

const auctionsNeedingOutcomeCheckStmt = db.prepare(`
  SELECT id, auction_id, url FROM auctions
  WHERE ended_at IS NOT NULL AND (outcome IS NULL OR (outcome = 'concluded' AND ended_at > ?))
`);

const setOutcomeStmt = db.prepare(`UPDATE auctions SET outcome = ? WHERE id = ?`);

const soonestEndsAtStmt = db.prepare(`
  SELECT MIN(ends_at) as soonest FROM auctions WHERE ended_at IS NULL AND phase = 'active'
`);

const auctionsMissingDetailStmt = db.prepare(`
  SELECT a.id, a.auction_id, a.url
  FROM auctions a
  LEFT JOIN auction_details d ON d.auction_id = a.id
  WHERE a.ended_at IS NULL AND d.id IS NULL
`);

const auctionsMissingImagesStmt = db.prepare(`
  SELECT a.id, a.auction_id, a.url
  FROM auctions a
  JOIN auction_details d ON d.auction_id = a.id
  WHERE NOT EXISTS (SELECT 1 FROM auction_images i WHERE i.auction_id = a.id)
`);

const upsertDetailStmt = db.prepare(`
  INSERT INTO auction_details (
    auction_id, address, city, deposit, current_price, status,
    registration_start, registration_end, auction_start, auction_end,
    announcement_header, announcement_date, announcement_body, announcement_menetluse_nr,
    announcement_provider, announcement_publisher, announcement_number, property_key, scraped_at
  )
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(auction_id) DO UPDATE SET
    address = excluded.address,
    city = excluded.city,
    deposit = excluded.deposit,
    current_price = excluded.current_price,
    status = excluded.status,
    registration_start = excluded.registration_start,
    registration_end = excluded.registration_end,
    auction_start = excluded.auction_start,
    auction_end = excluded.auction_end,
    announcement_header = excluded.announcement_header,
    announcement_date = excluded.announcement_date,
    announcement_body = excluded.announcement_body,
    announcement_menetluse_nr = excluded.announcement_menetluse_nr,
    announcement_provider = excluded.announcement_provider,
    announcement_publisher = excluded.announcement_publisher,
    announcement_number = excluded.announcement_number,
    property_key = excluded.property_key,
    scraped_at = excluded.scraped_at
`);

const deleteImagesStmt = db.prepare('DELETE FROM auction_images WHERE auction_id = ?');
const insertImageStmt = db.prepare(`
  INSERT INTO auction_images (auction_id, source_url, local_path, sort_order, downloaded_at)
  VALUES (?, ?, ?, ?, ?)
`);

const auctionByPublicIdStmt = db.prepare('SELECT * FROM auctions WHERE auction_id = ?');
const detailByAuctionRowIdStmt = db.prepare('SELECT * FROM auction_details WHERE auction_id = ?');
const imagesByAuctionRowIdStmt = db.prepare('SELECT * FROM auction_images WHERE auction_id = ? ORDER BY sort_order');
// registration-phase auctions get no price_history rows until they go active,
// so fall back to the listing's starting price as of when it was first seen
const priceTimelineSelect = `
  SELECT a.auction_id, COALESCE(p.price, a.starting_price) AS price, COALESCE(p.scraped_at, a.first_seen_at) AS at
  FROM auctions a
  LEFT JOIN price_history p ON p.auction_id = a.id
`;
const priceTimelineByAuctionRowIdStmt = db.prepare(`${priceTimelineSelect} WHERE a.id = ?`);
const priceTimelineByPropertyKeyStmt = db.prepare(`
  ${priceTimelineSelect}
  JOIN auction_details d ON d.auction_id = a.id
  WHERE d.property_key = ?
`);

export function recordScrape(items) {
  const now = new Date().toISOString();
  const seenAuctionIds = new Set();

  db.exec('BEGIN');
  try {
    for (const item of items) {
      seenAuctionIds.add(item.id);
      const price = parsePrice(item.startingPrice);
      const endsAt = new Date(Date.now() + parseDurationMs(item.timeLeft)).toISOString();
      const existing = getAuctionStmt.get(item.id);

      if (!existing) {
        insertAuctionStmt.run(item.id, item.title, item.url, item.catastralUnit || null, price, item.timeLeft, now, now, endsAt);
        const inserted = getAuctionStmt.get(item.id);
        insertSnapshotStmt.run(inserted.id, price, now);
      } else {
        touchAuctionStmt.run(item.title, item.url, item.catastralUnit || null, item.timeLeft, now, endsAt, item.id);
        const latest = latestSnapshotStmt.get(existing.id);
        if (!latest || latest.price !== price) {
          insertSnapshotStmt.run(existing.id, price, now);
        }
      }
    }

    for (const row of activeAuctionIdsStmt.all()) {
      if (!seenAuctionIds.has(row.auction_id)) {
        endAuctionStmt.run(now, row.id);
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function recordUpcomingAuctions(items) {
  const now = new Date().toISOString();
  const seenAuctionIds = new Set(items.map((item) => item.id));

  db.exec('BEGIN');
  try {
    for (const item of items) {
      const price = parsePrice(item.startingPrice);
      const existing = getAuctionStmt.get(item.id);

      if (!existing) {
        insertUpcomingAuctionStmt.run(item.id, item.title, item.url, item.catastralUnit || null, price, item.timeLeft, now, now);
      } else if (existing.phase === 'registration') {
        touchUpcomingAuctionStmt.run(item.title, item.url, item.catastralUnit || null, item.timeLeft, now, item.id);
      }
      // if it already exists as 'active' or already ended, the aktiiv scrape owns it — leave untouched
    }

    // dropped out of the registration feed without showing up in the aktiiv feed
    // (cancelled, sent to reappraisal, ...) — end it like the aktiiv scrape does
    for (const row of registrationAuctionIdsStmt.all()) {
      if (!seenAuctionIds.has(row.auction_id)) {
        endAuctionStmt.run(now, row.id);
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getAuctions(status = 'active') {
  const stmt = auctionsByStatusStmt[status] || auctionsByStatusStmt.active;
  return stmt.all();
}

const liveCadastralUnitsStmt = db.prepare('SELECT catastral_unit FROM auctions WHERE ended_at IS NULL AND catastral_unit IS NOT NULL');
const cadastralLocationsStmt = db.prepare('SELECT unit, lat, lon FROM cadastral_locations');
const insertCadastralLocationStmt = db.prepare('INSERT OR REPLACE INTO cadastral_locations (unit, lat, lon) VALUES (?, ?, ?)');

// cadastral unit -> { lat, lon }
export function getCadastralLocations() {
  return new Map(cadastralLocationsStmt.all().map(({ unit, lat, lon }) => [unit, { lat, lon }]));
}

export function getCadastralUnitsMissingLocation() {
  const known = getCadastralLocations();
  const units = liveCadastralUnitsStmt.all().flatMap((row) => row.catastral_unit.split(' ').filter(Boolean));
  return [...new Set(units)].filter((unit) => !known.has(unit));
}

export function saveCadastralLocations(locations) {
  for (const { unit, lat, lon } of locations) {
    insertCadastralLocationStmt.run(unit, lat, lon);
  }
}

export function getFavoriteIds() {
  return new Set(favoriteIdsStmt.all().map((r) => r.auction_id));
}

export function addFavorite(auctionId) {
  addFavoriteStmt.run(auctionId, new Date().toISOString());
}

export function removeFavorite(auctionId) {
  removeFavoriteStmt.run(auctionId);
}

// Open auctions that can trigger a notification: favorited active ones (ending soon)
// and every registration-phase one (starting soon).
const notificationSourcesStmt = db.prepare(`
  SELECT a.auction_id, a.title, a.phase, a.ends_at, a.time_left, a.last_seen_at, a.starting_price
  FROM auctions a
  LEFT JOIN favorites f ON f.auction_id = a.auction_id
  WHERE a.ended_at IS NULL
    AND ((a.phase = 'active' AND f.auction_id IS NOT NULL) OR a.phase = 'registration')
`);

export function getNotificationSources() {
  return notificationSourcesStmt.all();
}

// recheckSince: also return auctions marked 'concluded' that ended after this ISO time
export function getAuctionsNeedingOutcomeCheck(recheckSince) {
  return auctionsNeedingOutcomeCheckStmt.all(recheckSince);
}

export function setAuctionOutcome(auctionRowId, outcome) {
  setOutcomeStmt.run(outcome, auctionRowId);
}

export function getSoonestEndsAt() {
  return soonestEndsAtStmt.get().soonest;
}

export function getAuctionsMissingDetail() {
  return auctionsMissingDetailStmt.all();
}

export function getAuctionsMissingImages() {
  return auctionsMissingImagesStmt.all();
}

export function saveAuctionImages(auctionRowId, imageRecords) {
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    deleteImagesStmt.run(auctionRowId);
    imageRecords.forEach((img, i) => {
      insertImageStmt.run(auctionRowId, img.sourceUrl, img.localPath, i, now);
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function saveAuctionDetail(auctionRowId, detail, imageRecords) {
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    upsertDetailStmt.run(
      auctionRowId,
      detail.address,
      detail.city,
      detail.deposit,
      detail.currentPrice,
      detail.status,
      detail.registrationStart,
      detail.registrationEnd,
      detail.auctionStart,
      detail.auctionEnd,
      detail.announcement.header,
      detail.announcement.date,
      detail.announcement.body,
      detail.announcement.menetluse_nr,
      detail.announcement.provider,
      detail.announcement.publisher,
      detail.announcement.number,
      parsePropertyKey({ body: detail.announcement.body, address: detail.address, city: detail.city }),
      now
    );

    deleteImagesStmt.run(auctionRowId);
    imageRecords.forEach((img, i) => {
      insertImageStmt.run(auctionRowId, img.sourceUrl, img.localPath, i, now);
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getAuctionWithDetail(publicId) {
  const auction = auctionByPublicIdStmt.get(publicId);
  if (!auction) return null;

  const detail = detailByAuctionRowIdStmt.get(auction.id) || null;

  // all listings of the same property (re-listings get a new okid), keeping
  // only the points where the price changed
  const timelineRows = detail?.property_key
    ? priceTimelineByPropertyKeyStmt.all(detail.property_key)
    : priceTimelineByAuctionRowIdStmt.all(auction.id);
  timelineRows.sort((a, b) => a.at.localeCompare(b.at));

  const priceHistory = [];
  for (const row of timelineRows) {
    const prev = priceHistory[priceHistory.length - 1];
    if (prev && prev.price === row.price) continue;
    priceHistory.push({
      auctionId: row.auction_id,
      price: row.price,
      at: row.at,
      changePct: prev && prev.price ? ((row.price - prev.price) / prev.price) * 100 : null,
    });
  }
  priceHistory.reverse();

  return {
    auction,
    detail,
    latestPrice: latestSnapshotStmt.get(auction.id)?.price ?? null,
    images: imagesByAuctionRowIdStmt.all(auction.id),
    priceHistory,
  };
}
