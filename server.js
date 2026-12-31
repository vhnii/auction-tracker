import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseDaysLeft, parseDurationMs, formatPrice, formatPercent, formatDate } from './utils/parse.js'
import { toThumbPath } from './utils/images.js'
import { getAuctions, getAuctionWithDetail, getFavoriteIds, addFavorite, removeFavorite, getNotificationSources, getCadastralLocations } from './db/queries.js'
import { startScheduler, runScrape } from './scheduler.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = express()

function parseFilterNumber(value) {
  const n = Number(value);
  return value === '' || Number.isNaN(n) ? null : n;
}
// Shared by the dashboard and the map: turns DB rows into view items and applies the filters in the query string.
function getFilteredItems(rows, query) {
  const { search = '', priceMin = '', priceMax = '', time = '', sort = 'time-asc' } = query;

  const q = search.toLowerCase();
  const min = parseFilterNumber(priceMin);
  const max = parseFilterNumber(priceMax);
  const maxDays = parseFilterNumber(time);
  const favoriteIds = getFavoriteIds();

  return rows
    .map((row) => ({
      id: row.auction_id,
      isFavorite: favoriteIds.has(row.auction_id),
      title: row.title,
      url: row.url,
      catastralUnits: (row.catastral_unit || '').split(' ').filter(Boolean),
      startingPrice: formatPrice(row.starting_price),
      currentPrice: row.latest_price != null ? formatPrice(row.latest_price) : null,
      priceRaised: row.latest_price != null && row.latest_price > row.starting_price,
      timeLeft: row.time_left || '',
      priceValue: row.starting_price,
      latestPriceValue: row.latest_price ?? row.starting_price,
      daysLeft: parseDaysLeft(row.time_left || ''),
      durationMs: parseDurationMs(row.time_left || ''),
      endsAt: row.ends_at || null,
      thumbnail: row.thumbnail ? `/images/${toThumbPath(row.thumbnail)}` : null,
      ended: Boolean(row.ended_at),
      endedAt: row.ended_at ? formatDate(row.ended_at) : null,
      outcome: row.outcome,
      upcoming: row.phase === 'registration',
    }))
    .filter((item) =>
      item.title.toLowerCase().includes(q)
      && (min === null || item.priceValue >= min)
      && (max === null || item.priceValue <= max)
      && (maxDays === null || item.daysLeft <= maxDays))
    .sort((a, b) => {
      if (sort === 'price-asc') return a.priceValue - b.priceValue;
      if (sort === 'price-desc') return b.priceValue - a.priceValue;
      return a.durationMs - b.durationMs;
    });
}

app.set('view engine', 'pug');
app.use('/images', express.static(path.join(__dirname, 'db', 'images')));
app.use('/static', express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  const search = req.query.search || '';
  const priceMin = req.query.priceMin || '';
  const priceMax = req.query.priceMax || '';
  const time = req.query.time || '';
  const sort = req.query.sort || 'time-asc';
  const status = ['active', 'ended', 'upcoming', 'all', 'favorites'].includes(req.query.status) ? req.query.status : 'active';

  // ?id= renders a single card, used by the dashboard to refresh an ended auction
  const rows = getAuctions(status).filter((row) => !req.query.id || row.auction_id === req.query.id);
  const items = getFilteredItems(rows, req.query);

  const soonestItem = items.length
    ? items.reduce((min, i) => (i.durationMs < min.durationMs ? i : min))
    : null;

  const stats = {
    count: items.length,
    lowestPriceLabel: items.length
      ? items.reduce((min, i) => (i.priceValue < min.priceValue ? i : min)).startingPrice
      : '—',
    soonestLabel: soonestItem ? soonestItem.timeLeft : '—',
    soonestEndsAt: soonestItem ? soonestItem.endsAt : null,
  };

  const hasActiveFilters = Boolean(search || priceMin || priceMax || time || status !== 'active');

  const PAGE_SIZE = 16;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageItems = items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const hasMore = page * PAGE_SIZE < items.length;

  res.render('dashboard', { items: pageItems, stats, search, priceMin, priceMax, time, sort, status, hasActiveFilters, page, hasMore });
})

app.get('/map', (req, res) => {
  res.render('map');
})

// Live auctions with coordinates, active and upcoming together: the map page itself toggles between them.
app.get('/map/data', (req, res) => {
  const rows = req.query.status === 'favorites'
    ? getAuctions('favorites')
    : [...getAuctions('active'), ...getAuctions('upcoming')];
  const liveItems = getFilteredItems(rows, req.query).filter((item) => !item.ended);
  const locations = getCadastralLocations();

  const items = liveItems.flatMap((item) => {
    // an auction can cover several cadastral units; one marker on the first located one is enough
    const unit = item.catastralUnits.find((u) => locations.has(u));
    if (!unit) return [];
    return [{
      id: item.id,
      title: item.title,
      price: item.latestPriceValue,
      priceLabel: item.currentPrice || item.startingPrice,
      timeLeft: item.timeLeft,
      endsAt: item.endsAt,
      upcoming: item.upcoming,
      thumbnail: item.thumbnail,
      ...locations.get(unit),
    }];
  });

  res.json({ items, unlocatedCount: liveItems.length - items.length });
})

app.get('/auction/:id', (req, res) => {
  const data = getAuctionWithDetail(req.params.id);
  if (!data) return res.status(404).send('Oksjonit ei leitud');

  const { auction, detail, latestPrice, images, priceHistory } = data;

  const firstEntry = priceHistory[priceHistory.length - 1];
  const totalChangePct = priceHistory.length > 1 && firstEntry.price
    ? ((auction.starting_price - firstEntry.price) / firstEntry.price) * 100
    : 0;

  res.render('auction-detail', {
    auction: {
      id: auction.auction_id,
      isFavorite: getFavoriteIds().has(auction.auction_id),
      title: auction.title,
      url: auction.url,
      catastralUnits: (auction.catastral_unit || '').split(' ').filter(Boolean),
      startingPrice: formatPrice(auction.starting_price),
      timeLeft: auction.time_left || '',
      upcoming: auction.phase === 'registration',
      ended: Boolean(auction.ended_at),
      reappraisal: auction.outcome === 'reappraisal',
      // detail page is scraped only once, so prefer the listing feed's latest price
      currentPrice: latestPrice !== null ? formatPrice(latestPrice) : detail?.current_price || null,
    },
    detail,
    images: images.map((img) => ({
      full: `/images/${img.local_path}`,
      thumb: `/images/${toThumbPath(img.local_path)}`,
    })),
    priceHistory: priceHistory.map((row) => ({
      auctionId: row.auctionId,
      isCurrent: row.auctionId === auction.auction_id,
      price: formatPrice(row.price),
      date: formatDate(row.at),
      changePct: row.changePct,
      change: row.changePct === null ? null : formatPercent(row.changePct),
    })),
    priceChange: totalChangePct
      ? {
          pct: totalChangePct,
          label: formatPercent(totalChangePct),
          firstPrice: formatPrice(firstEntry.price),
          firstDate: formatDate(firstEntry.at),
        }
      : null,
  });
})

app.put('/favorites/:id', (req, res) => {
  addFavorite(req.params.id);
  res.sendStatus(204);
})

app.delete('/favorites/:id', (req, res) => {
  removeFavorite(req.params.id);
  res.sendStatus(204);
})

// Current notifications, derived on the fly: favorited auctions ending within 24h and registration-phase auctions starting within 24h.

app.get('/notifications', (req, res) => {
  const HOUR = 60 * 60 * 1000;
  const now = Date.now();
  const events = [];

  for (const row of getNotificationSources()) {
    if (row.phase === 'registration') {
      const startsAt = new Date(row.last_seen_at).getTime() + parseDurationMs(row.time_left || '');
      if (startsAt > now && startsAt - now <= 24 * HOUR) {
        events.push({ key: `${row.auction_id}:start`, type: 'starting', id: row.auction_id, title: row.title, at: new Date(startsAt).toISOString(), price: formatPrice(row.starting_price) });
      }
    } else if (row.ends_at) {
      const left = new Date(row.ends_at).getTime() - now;
      if (left > 0 && left <= 24 * HOUR) {
        const tier = left <= HOUR ? '1h' : '24h';
        events.push({ key: `${row.auction_id}:end:${tier}`, type: 'ending', id: row.auction_id, title: row.title, at: row.ends_at });
      }
    }
  }

  events.sort((a, b) => a.at.localeCompare(b.at));
  res.json(events);
})

app.post('/scrape', async (req, res) => {
  await runScrape({ quick: req.query.full !== '1' });
  res.sendStatus(200);
})

app.listen(3000, () => {
  console.log('Server is running on http://localhost:3000')
  if (process.env.ENABLE_SCHEDULER === 'true') startScheduler();
})
