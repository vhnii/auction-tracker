import cron from 'node-cron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrapeAuctions, scrapeUpcomingAuctions, scrapeAuctionDetail } from './scraper.js';
import { recordScrape, recordUpcomingAuctions, getSoonestEndsAt, getAuctionsMissingDetail, saveAuctionDetail, getAuctionsNeedingOutcomeCheck, setAuctionOutcome, getCadastralUnitsMissingLocation, saveCadastralLocations } from './db/queries.js';
import { downloadImage } from './utils/images.js';
import { geocodeCadastralUnits } from './utils/geocode.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IMAGES_DIR = path.join(__dirname, 'db', 'images');

const CLOSING_WINDOW_MS = 15 * 60 * 1000;
const WATCH_TICK_MS = 10 * 1000;
const CLOSING_SCRAPE_INTERVAL_MS = 2 * 60 * 1000;
// the site only shows whole minutes, so the real end can be up to 60s after ends_at
const END_GRACE_MS = 65 * 1000;
const OVERDUE_SCRAPE_INTERVAL_MS = 30 * 1000;
const OUTCOME_RECHECK_MS = 24 * 60 * 60 * 1000;
const DETAIL_REQUEST_DELAY_MS = 400;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function scrapeMissingDetails() {
  const pending = getAuctionsMissingDetail();
  let succeeded = 0;

  for (const auction of pending) {
    try {
      const detail = await scrapeAuctionDetail(auction.url);

      const imageRecords = [];
      for (const thumbUrl of detail.images) {
        try {
          const { filename, sourceUrl } = await downloadImage(thumbUrl, path.join(IMAGES_DIR, auction.auction_id));
          imageRecords.push({ sourceUrl, localPath: `${auction.auction_id}/${filename}` });
        } catch (err) {
          console.error(`[scrape] failed to download image ${thumbUrl} for auction ${auction.auction_id}:`, err.message);
        }
      }

      saveAuctionDetail(auction.id, detail, imageRecords);
      succeeded++;
    } catch (err) {
      console.error(`[scrape] failed to fetch detail for auction ${auction.auction_id}:`, err);
    }
    await sleep(DETAIL_REQUEST_DELAY_MS);
  }

  if (succeeded) {
    console.log(`[scrape] fetched details + images for ${succeeded} auctions`);
  }
}

// Coordinates for the map. A failure here must not stop the rest of the scrape;
// units still missing are retried on the next run.
async function geocodeMissingUnits() {
  const missing = getCadastralUnitsMissingLocation();
  if (!missing.length) return;

  try {
    const locations = await geocodeCadastralUnits(missing);
    saveCadastralLocations(locations);
    console.log(`[scrape] located ${locations.length} of ${missing.length} new cadastral units`);
  } catch (err) {
    console.error('[scrape] failed to locate cadastral units:', err);
  }
}

// recheckRecent: an outcome checked seconds after the end may be 'concluded' only
// because the site hadn't updated the page yet, so look at recent ones again.
async function checkEndedAuctionOutcomes({ recheckRecent }) {
  const recheckSince = new Date(Date.now() - (recheckRecent ? OUTCOME_RECHECK_MS : 0)).toISOString();
  const pending = getAuctionsNeedingOutcomeCheck(recheckSince);
  let reappraisalCount = 0;
  let concludedCount = 0;

  for (const auction of pending) {
    try {
      const detail = await scrapeAuctionDetail(auction.url);
      const outcome = detail.pageMatchesId && (detail.status || detail.upcomingCountdown)
        ? 'reappraisal'
        : 'concluded';

      setAuctionOutcome(auction.id, outcome);
      if (outcome === 'reappraisal') reappraisalCount++; else concludedCount++;
    } catch (err) {
      console.error(`[scrape] failed to check outcome for auction ${auction.auction_id}:`, err);
    }
    await sleep(DETAIL_REQUEST_DELAY_MS);
  }

  if (pending.length) {
    console.log(`[scrape] outcome check: ${reappraisalCount} re-appraised, ${concludedCount} concluded`);
  }
}

let isScraping = false;

// quick: only the active-auction listing, missing details/images and outcomes
// of newly ended auctions. Full runs also scrape upcoming (registration-open)
// auctions and re-check recent outcomes — needed twice a day, not on every refresh.
export async function runScrape({ quick = false } = {}) {
  if (isScraping) {
    console.log('[scrape] skipped: already running');
    return;
  }

  isScraping = true;
  try {
    const items = await scrapeAuctions();
    recordScrape(items);
    console.log(`[scrape] recorded ${items.length} items at ${new Date().toISOString()}`);

    if (!quick) {
      const upcomingItems = await scrapeUpcomingAuctions();
      recordUpcomingAuctions(upcomingItems);
      console.log(`[scrape] recorded ${upcomingItems.length} upcoming (registration-open) items`);
    }

    await geocodeMissingUnits();
    await scrapeMissingDetails();
    await checkEndedAuctionOutcomes({ recheckRecent: !quick });
  } catch (err) {
    console.error('[scrape] run failed:', err);
  } finally {
    isScraping = false;
  }
}

export function startScheduler() {
  runScrape();

  cron.schedule('0 8,20 * * *', runScrape);

  let lastWatchScrapeAt = 0;
  setInterval(async () => {
    const soonestEndsAt = getSoonestEndsAt();
    if (!soonestEndsAt) return;

    const msUntilEnd = new Date(soonestEndsAt).getTime() - Date.now();
    if (msUntilEnd > CLOSING_WINDOW_MS) return;

    const interval = msUntilEnd <= -END_GRACE_MS ? OVERDUE_SCRAPE_INTERVAL_MS : CLOSING_SCRAPE_INTERVAL_MS;
    if (Date.now() - lastWatchScrapeAt < interval) return;

    lastWatchScrapeAt = Date.now();
    await runScrape({ quick: true });
  }, WATCH_TICK_MS);

  console.log('Scheduler started: 08:00/20:00 baseline + closing-window watcher');
}
