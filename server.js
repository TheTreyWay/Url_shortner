import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import path from 'path';
import { fileURLToPath } from 'url';
import dns from 'node:dns';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

// Middleware
app.use(cors());
app.use(express.urlencoded({ extended: false })); // for form POST (application/x-www-form-urlencoded)
app.use(express.json());
app.use('/public', express.static(path.join(__dirname, 'public')));

// View
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Mongo
const { MONGO_URI, PORT = 3000 } = process.env;
mongoose.set('strictQuery', true);
mongoose
  .connect(MONGO_URI)
  .then(() => console.log('✅ MongoDB connected'))
  .catch((e) => console.error('Mongo connect error:', e.message));

// Counter model for numeric short IDs
const counterSchema = new mongoose.Schema({
  name: { type: String, unique: true },
  seq: { type: Number, default: 0 },
});
const Counter = mongoose.model('Counter', counterSchema);

// URL model
const urlSchema = new mongoose.Schema({
  original_url: { type: String, required: true },
  short_url: { type: Number, unique: true, index: true },
});
const Url = mongoose.model('Url', urlSchema);

// Helper to get the next sequence number
async function getNextSequence(name = 'url_counter') {
  const doc = await Counter.findOneAndUpdate(
    { name },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );
  return doc.seq;
}

// Basic URL validation (must be http/https); optional DNS check per FCC style
async function validateHttpUrl(u) {
  let parsed;
  try {
    parsed = new URL(u);
  } catch (_) {
    return false;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return false;

  // Optional DNS check (FCC classic project often does this)
  try {
    await dns.promises.lookup(parsed.hostname);
  } catch {
    // If DNS fails, we can still choose to reject. FCC samples do reject.
    return false;
  }
  return true;
}

// --- helpers ---
let memStore = [];       // in-memory fallback [{ short: 1, original: 'https://...' }, ...]
let memCounter = 0;

function isValidHttpUrl(u) {
  try {
    const parsed = new URL(u);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    // very basic hostname check; skip DNS lookups for reliability
    return !!parsed.hostname;
  } catch {
    return false;
  }
}

// --- POST /api/shorturl ---
app.post('/api/shorturl', async (req, res) => {
  try {
    const url = req.body.url; // FCC sends urlencoded "url"
    if (!isValidHttpUrl(url)) {
      return res.json({ error: 'invalid url' });
    }

    // If Mongo connected, use DB. Otherwise, use memory fallback.
    if (mongoose.connection.readyState === 1) {
      // DB path
      let found = await Url.findOne({ original_url: url });
      if (found) {
        return res.json({ original_url: found.original_url, short_url: found.short_url });
      }
      const nextId = await getNextSequence();
      const created = await Url.create({ original_url: url, short_url: nextId });
      return res.json({ original_url: created.original_url, short_url: created.short_url });
    } else {
      // Memory path
      const existing = memStore.find(e => e.original === url);
      if (existing) return res.json({ original_url: existing.original, short_url: existing.short });

      memCounter += 1;
      const entry = { short: memCounter, original: url };
      memStore.push(entry);
      return res.json({ original_url: entry.original, short_url: entry.short });
    }
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
});

// --- GET /api/shorturl/:short ---
app.get('/api/shorturl/:short', async (req, res) => {
  try {
    const short = Number(req.params.short);
    if (Number.isNaN(short)) return res.json({ error: 'No short URL found' });

    if (mongoose.connection.readyState === 1) {
      const doc = await Url.findOne({ short_url: short });
      if (!doc) return res.json({ error: 'No short URL found' });
      return res.redirect(doc.original_url);
    } else {
      const row = memStore.find(e => e.short === short);
      if (!row) return res.json({ error: 'No short URL found' });
      return res.redirect(row.original);
    }
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'server error' });
  }
});


app.listen(PORT, () => {
  console.log(`🚀 Server listening on http://localhost:${PORT}`);
});
