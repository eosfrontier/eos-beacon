/*
  The broadcast catalogue, server side: what public/broadcasts.js and the video pages define, plus the
  sound each alert page plays. Served as JSON at /api/broadcasts, for clients that don't run
  broadcasts.js (such as the Beacon phone app), and used by index.js to know the reset broadcast and
  to add the sound to every broadcast it sends.

  broadcasts.js stays the one place where broadcasts are defined: it is run here in a sandbox with
  its own broadcastObj constructor, so the browser code needs no change.
*/
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const publicDir = path.join(__dirname, 'public');
const broadcastsDir = path.join(publicDir, 'broadcasts');
const videosDir = path.join(broadcastsDir, 'videos');

/* The fallback, should broadcasts.js ever lose its bcreset. Same values as broadcasts.js. */
const DEFAULT_RESET = { title: 'Standby', file: 'bcdefault', priority: 99, duration: '0', colorscheme: '0' };

/* Path of a broadcast's page, or null when the name would lead outside public/broadcasts. */
function pagePath(file) {
  if (typeof file !== 'string' || file === '') return null;
  const resolved = path.resolve(broadcastsDir, file + '.html');
  return resolved.startsWith(broadcastsDir + path.sep) ? resolved : null;
}

/* Whether the page exists, with the exact letter case: a Linux server is case-sensitive, Windows isn't. */
function pageExists(file) {
  const page = pagePath(file);
  if (page === null) return false;
  let dir = broadcastsDir;
  for (const part of path.relative(broadcastsDir, page).split(path.sep)) {
    try {
      if (!fs.readdirSync(dir).includes(part)) return false;
    } catch (err) {
      return false;
    }
    dir = path.join(dir, part);
  }
  return true;
}

/* The clip an alert page plays, from its generateAudioPlayer('clip', 'repeat') call. Calls inside a
   comment don't count: bcdefault.html has its twobeep commented out, so Standby plays nothing. */
function soundFor(file) {
  const page = pagePath(file);
  if (page === null) return null;
  try {
    const html = fs.readFileSync(page, 'utf8')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    const match = html.match(/generateAudioPlayer\(\s*['"]([^'"]+)['"]\s*(?:,\s*['"]?(\d+)['"]?)?/);
    if (match) return { sound: match[1], repeat: match[2] ? Number(match[2]) : 1 };
  } catch (err) {
    console.log('(!) could not read broadcast page ' + file + ': ' + err.message);
  }
  return null;
}

/* Every broadcastObj that public/broadcasts.js declares, keyed by its variable name. */
function definedBroadcasts() {
  const context = {};
  try {
    const source = fs.readFileSync(path.join(publicDir, 'broadcasts.js'), 'utf8');
    vm.runInNewContext(source, context, { filename: 'broadcasts.js', timeout: 1000 });
  } catch (err) {
    console.log('(!) could not read public/broadcasts.js: ' + err.message);
    return {};
  }
  const found = {};
  for (const [key, value] of Object.entries(context)) {
    if (value && typeof value === 'object' && typeof value.file === 'string' && 'priority' in value) {
      found[key] = {
        key: key,
        title: value.title,
        file: value.file,
        priority: value.priority,
        duration: value.duration,
        colorscheme: value.colorscheme,
      };
    }
  }
  return found;
}

/* The video broadcasts: one page per video in public/broadcasts/videos, titled by its <title>. */
function videoBroadcasts() {
  let files;
  try {
    files = fs.readdirSync(videosDir).filter((file) => file.endsWith('.html'));
  } catch (err) {
    return [];
  }
  return files.map((file) => {
    const key = file.replace('.html', '');
    let title = 'Untitled Broadcast';
    try {
      const match = fs.readFileSync(path.join(videosDir, file), 'utf8').match(/<title>(.*?)<\/title>/i);
      if (match && match[1]) title = match[1];
    } catch (err) {
      /* keep the default title */
    }
    return { key: key, title: title, file: `videos/${key}`, priority: 9, duration: '0', colorscheme: '0' };
  });
}

/* All broadcasts, each with the sound its page plays (sound: null when it plays none). */
function allBroadcasts() {
  const list = Object.values(definedBroadcasts()).concat(videoBroadcasts());
  return list.map((bc) => Object.assign({}, bc, soundFor(bc.file) || { sound: null, repeat: 0 }));
}

/* The broadcast that clears the screens: broadcasts.js's bcreset. */
function resetBroadcast() {
  const bcreset = definedBroadcasts().bcreset;
  if (!bcreset) return Object.assign({}, DEFAULT_RESET);
  const { key, ...broadcast } = bcreset;
  return broadcast;
}

/* Logs the broadcasts whose page is missing: the server refuses those. */
function checkPages() {
  const missing = allBroadcasts().filter((bc) => !pageExists(bc.file));
  missing.forEach((bc) => console.log(`(!) broadcast '${bc.key}' has no page public/broadcasts/${bc.file}.html`));
  return missing.length;
}

module.exports = { allBroadcasts, videoBroadcasts, resetBroadcast, soundFor, pageExists, checkPages };
