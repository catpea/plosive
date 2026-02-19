var http = require('http');
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');

var PORT = 8070;
var BASE = path.join(__dirname, 'projects');

var MIME = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.md': 'text/plain',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.txt': 'text/plain',
  '.wav': 'audio/wav'
};

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function readBody(req, cb) {
  var chunks = [];
  req.on('data', function (c) { chunks.push(c); });
  req.on('end', function () { cb(Buffer.concat(chunks)); });
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data, null, 2));
}

function serveFile(res, filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404); res.end('not found'); return;
  }
  var ext = path.extname(filePath);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
}

function serveIndex(res, projectId) {
  var indexPath = path.join(__dirname, 'index.html');
  var html = fs.readFileSync(indexPath, 'utf8');
  if (projectId) {
    var script = '<script>window.__plosive={projectId:"' + projectId + '"};</script>';
    html = html.replace('</head>', script + '\n</head>');
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(html);
}

function readProjectJSON(id) {
  var projectDir = path.join(BASE, id);
  if (!fs.existsSync(projectDir)) return null;

  var meta = {};
  var metaPath = path.join(projectDir, 'meta.json');
  try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch (e) {}

  var text = '';
  var textPath = path.join(projectDir, 'text.md');
  try { text = fs.readFileSync(textPath, 'utf8'); } catch (e) {}

  var state = { cardIds: [], segments: {}, images: {} };
  var statePath = path.join(projectDir, 'state.json');
  try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch (e) {}

  return {
    id: id,
    title: meta.title || '',
    created: meta.created || 0,
    text: text,
    cardIds: state.cardIds || [],
    segments: state.segments || {},
    images: state.images || {}
  };
}

function projectListHTML() {
  ensureDir(BASE);
  var dirs = fs.readdirSync(BASE).filter(function (d) {
    return fs.statSync(path.join(BASE, d)).isDirectory();
  });

  var rows = [];
  for (var i = 0; i < dirs.length; i++) {
    var metaPath = path.join(BASE, dirs[i], 'meta.json');
    if (!fs.existsSync(metaPath)) continue;
    try {
      var meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      rows.push(meta);
    } catch (e) { continue; }
  }

  rows.sort(function (a, b) { return (b.created || 0) - (a.created || 0); });

  var html = '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1.0">' +
    '<meta name="color-scheme" content="dark light">' +
    '<title>Plosive - Projects</title>' +
    '<style>body{font-family:system-ui;max-width:640px;margin:40px auto;padding:0 16px}' +
    'h1{font-size:24px;margin-bottom:20px}' +
    'a.new{display:inline-block;margin-bottom:20px;padding:8px 20px;background:#2563eb;color:#fff;text-decoration:none;border-radius:6px}' +
    'table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px 12px;border-bottom:1px solid light-dark(#e5e7eb,#444)}' +
    'a{color:#2563eb}</style></head><body>' +
    '<h1>Projects</h1><a class="new" href="/new">New Project</a>';

  if (!rows.length) {
    html += '<p>No projects yet.</p>';
  } else {
    html += '<table><thead><tr><th>Created</th><th>Title</th></tr></thead><tbody>';
    for (var i = 0; i < rows.length; i++) {
      var date = new Date(rows[i].created).toLocaleString();
      var title = rows[i].title || '(untitled)';
      html += '<tr><td>' + date + '</td><td><a href="/project/' + rows[i].id + '">' +
        title.replace(/</g, '&lt;') + '</a></td></tr>';
    }
    html += '</tbody></table>';
  }

  html += '</body></html>';
  return html;
}

var server = http.createServer(function (req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(200); res.end(); return; }

  var url = req.url.split('?')[0];

  // Health check
  if (req.method === 'GET' && url === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }

  // GET / → redirect to /new
  if (req.method === 'GET' && url === '/') {
    res.writeHead(302, { 'Location': '/new' });
    res.end();
    return;
  }

  // GET /new → serve index.html (no project context)
  if (req.method === 'GET' && url === '/new') {
    serveIndex(res, null);
    return;
  }

  // GET /projects → project list HTML
  if (req.method === 'GET' && url === '/projects') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(projectListHTML());
    return;
  }

  // GET /api/projects → JSON list
  if (req.method === 'GET' && url === '/api/projects') {
    ensureDir(BASE);
    var dirs = fs.readdirSync(BASE).filter(function (d) {
      return fs.statSync(path.join(BASE, d)).isDirectory();
    });
    var list = [];
    for (var i = 0; i < dirs.length; i++) {
      var metaPath = path.join(BASE, dirs[i], 'meta.json');
      if (!fs.existsSync(metaPath)) continue;
      try { list.push(JSON.parse(fs.readFileSync(metaPath, 'utf8'))); } catch (e) {}
    }
    list.sort(function (a, b) { return (b.created || 0) - (a.created || 0); });
    json(res, 200, list);
    return;
  }

  // POST /api/projects → create project
  if (req.method === 'POST' && url === '/api/projects') {
    readBody(req, function (body) {
      try {
        var data = JSON.parse(body.toString());
        var text = data.text || '';
        if (!text.trim()) { json(res, 400, { error: 'empty text' }); return; }

        var id = crypto.randomUUID();
        var title = text.trim().split('\n')[0].substring(0, 100);
        var projectDir = path.join(BASE, id);
        ensureDir(projectDir);

        fs.writeFileSync(path.join(projectDir, 'text.md'), text);
        var meta = { id: id, title: title, created: Date.now() };
        fs.writeFileSync(path.join(projectDir, 'meta.json'), JSON.stringify(meta, null, 2));

        json(res, 201, { id: id });
      } catch (e) {
        json(res, 400, { error: 'invalid json' });
      }
    });
    return;
  }

  // --- Project .json (Reddit-style) ---
  // GET /project/:id.json → full project state as JSON
  var jsonMatch = url.match(/^\/project\/([a-f0-9-]+)\.json$/);
  if (req.method === 'GET' && jsonMatch) {
    var data = readProjectJSON(jsonMatch[1]);
    if (!data) { json(res, 404, { error: 'not found' }); return; }
    json(res, 200, data);
    return;
  }

  // --- Project API: audio ---
  // PUT /api/project/:id/audio/:filename → save audio blob
  var audioPutMatch = url.match(/^\/api\/project\/([a-f0-9-]+)\/audio\/([^/]+)$/);
  if (req.method === 'PUT' && audioPutMatch) {
    var audioDir = path.join(BASE, audioPutMatch[1], 'audio');
    ensureDir(audioDir);
    var filePath = path.join(audioDir, audioPutMatch[2]);
    if (!filePath.startsWith(BASE)) { res.writeHead(403); res.end(); return; }
    readBody(req, function (body) {
      fs.writeFileSync(filePath, body);
      res.writeHead(201, { 'Content-Type': 'text/plain' });
      res.end('saved');
    });
    return;
  }

  // GET /api/project/:id/audio/:filename → serve audio file
  var audioGetMatch = url.match(/^\/api\/project\/([a-f0-9-]+)\/audio\/([^/]+)$/);
  if (req.method === 'GET' && audioGetMatch) {
    var filePath = path.join(BASE, audioGetMatch[1], 'audio', audioGetMatch[2]);
    if (!filePath.startsWith(BASE)) { res.writeHead(403); res.end(); return; }
    serveFile(res, filePath);
    return;
  }

  // --- Project API: images ---
  // PUT /api/project/:id/image/:filename → save image
  var imagePutMatch = url.match(/^\/api\/project\/([a-f0-9-]+)\/image\/([^/]+)$/);
  if (req.method === 'PUT' && imagePutMatch) {
    var imageDir = path.join(BASE, imagePutMatch[1], 'images');
    ensureDir(imageDir);
    var filePath = path.join(imageDir, imagePutMatch[2]);
    if (!filePath.startsWith(BASE)) { res.writeHead(403); res.end(); return; }
    readBody(req, function (body) {
      fs.writeFileSync(filePath, body);
      res.writeHead(201, { 'Content-Type': 'text/plain' });
      res.end('saved');
    });
    return;
  }

  // GET /api/project/:id/image/:filename → serve image file
  var imageGetMatch = url.match(/^\/api\/project\/([a-f0-9-]+)\/image\/([^/]+)$/);
  if (req.method === 'GET' && imageGetMatch) {
    var filePath = path.join(BASE, imageGetMatch[1], 'images', imageGetMatch[2]);
    if (!filePath.startsWith(BASE)) { res.writeHead(403); res.end(); return; }
    serveFile(res, filePath);
    return;
  }

  // --- Project API: state ---
  // PUT /api/project/:id/state → save state.json
  var statePutMatch = url.match(/^\/api\/project\/([a-f0-9-]+)\/state$/);
  if (req.method === 'PUT' && statePutMatch) {
    var projectDir = path.join(BASE, statePutMatch[1]);
    if (!fs.existsSync(projectDir)) { res.writeHead(404); res.end('not found'); return; }
    readBody(req, function (body) {
      fs.writeFileSync(path.join(projectDir, 'state.json'), body);
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('saved');
    });
    return;
  }

  // GET /project/:id → serve index.html with context
  var projectMatch = url.match(/^\/project\/([a-f0-9-]+)$/);
  if (req.method === 'GET' && projectMatch) {
    var projectDir = path.join(BASE, projectMatch[1]);
    if (!fs.existsSync(projectDir)) { res.writeHead(404); res.end('not found'); return; }
    serveIndex(res, projectMatch[1]);
    return;
  }

  // GET /api/project/:id → JSON project data (legacy, now prefer .json)
  var apiProjectMatch = url.match(/^\/api\/project\/([a-f0-9-]+)$/);
  if (req.method === 'GET' && apiProjectMatch) {
    var data = readProjectJSON(apiProjectMatch[1]);
    if (!data) { json(res, 404, { error: 'not found' }); return; }
    json(res, 200, data);
    return;
  }

  // PUT /project/:projectId/section/:sectionId/:filename (legacy)
  var putMatch = url.match(/^\/project\/([^/]+)\/section\/([^/]+)\/([^/]+)$/);
  if (req.method === 'PUT' && putMatch) {
    var dir = path.join(BASE, putMatch[1], putMatch[2]);
    ensureDir(dir);
    var filePath = path.join(dir, putMatch[3]);
    if (!filePath.startsWith(BASE)) { res.writeHead(403); res.end(); return; }
    readBody(req, function (body) {
      fs.writeFileSync(filePath, body);
      res.writeHead(201, { 'Content-Type': 'text/plain' });
      res.end('saved');
    });
    return;
  }

  // GET /project/:projectId/filelist.txt — ffmpeg concat demuxer format
  var listMatch = url.match(/^\/project\/([^/]+)\/filelist\.txt$/);
  if (req.method === 'GET' && listMatch) {
    var projectDir = path.join(BASE, listMatch[1]);
    if (!fs.existsSync(projectDir)) { res.writeHead(404); res.end('not found'); return; }
    var state = { cardIds: [], segments: {} };
    var statePath = path.join(projectDir, 'state.json');
    try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch (e) {}

    var lines = ['# ffmpeg concat demuxer — audio segments in card order'];
    var cardIds = state.cardIds || [];
    var segments = state.segments || {};
    for (var ci = 0; ci < cardIds.length; ci++) {
      var segs = segments[cardIds[ci]];
      if (!segs) continue;
      for (var si = 0; si < segs.length; si++) {
        var ext = 'bin';
        var mime = segs[si].mimeType || '';
        if (mime.indexOf('webm') !== -1) ext = 'webm';
        else if (mime.indexOf('ogg') !== -1) ext = 'ogg';
        else if (mime.indexOf('mp4') !== -1) ext = 'mp4';
        else if (mime.indexOf('wav') !== -1) ext = 'wav';
        lines.push("file 'audio/" + segs[si].id + '.' + ext + "'");
      }
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(lines.join('\n') + '\n');
    return;
  }

  // GET /project/:projectId/slideshow.sh — ffmpeg slideshow script
  var slideMatch = url.match(/^\/project\/([^/]+)\/slideshow\.sh$/);
  if (req.method === 'GET' && slideMatch) {
    var projectDir = path.join(BASE, slideMatch[1]);
    if (!fs.existsSync(projectDir)) { res.writeHead(404); res.end('not found'); return; }
    var state = { cardIds: [], segments: {}, images: {} };
    var statePath = path.join(projectDir, 'state.json');
    try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch (e) {}

    var cardIds = state.cardIds || [];
    var segments = state.segments || {};
    var images = state.images || {};

    // Build per-card audio file lists and image info
    var cards = [];
    for (var ci = 0; ci < cardIds.length; ci++) {
      var cid = cardIds[ci];
      var segs = segments[cid] || [];
      var audioFiles = [];
      for (var si = 0; si < segs.length; si++) {
        var ext = 'bin';
        var mime = segs[si].mimeType || '';
        if (mime.indexOf('webm') !== -1) ext = 'webm';
        else if (mime.indexOf('ogg') !== -1) ext = 'ogg';
        else if (mime.indexOf('mp4') !== -1) ext = 'mp4';
        else if (mime.indexOf('wav') !== -1) ext = 'wav';
        audioFiles.push('audio/' + segs[si].id + '.' + ext);
      }
      var img = images[cid] ? 'images/' + cid + '.' + images[cid].ext : null;
      cards.push({ id: cid, audioFiles: audioFiles, image: img });
    }

    var sh = '#!/bin/bash\n';
    sh += '# Plosive slideshow builder — generated script\n';
    sh += '# Run from the project directory: projects/' + slideMatch[1] + '/\n';
    sh += '# Usage: bash slideshow.sh output.mp4\n\n';
    sh += 'set -e\n';
    sh += 'OUTPUT="${1:-slideshow.mp4}"\n';
    sh += 'DIR="$(cd "$(dirname "$0")" && pwd)"\n';
    sh += 'cd "$DIR"\n\n';

    // Step 1: concat all audio via filelist.txt (saved to project dir so relative paths work)
    sh += '# Step 1: Concatenate audio segments\n';
    sh += 'curl -s "http://localhost:' + PORT + '/project/' + slideMatch[1] + '/filelist.txt" > filelist.txt\n';
    sh += 'ffmpeg -y -loglevel error -f concat -safe 0 -i filelist.txt -c copy combined-audio.webm\n';
    sh += 'TOTAL_DUR=$(ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 combined-audio.webm)\n\n';

    // Step 2: probe per-card durations
    sh += '# Step 2: Compute per-card durations\n';
    for (var ci = 0; ci < cards.length; ci++) {
      var c = cards[ci];
      var varName = 'DUR_' + ci;
      if (!c.audioFiles.length) {
        sh += varName + '=0\n';
      } else if (c.audioFiles.length === 1) {
        sh += varName + '=$(ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "' + c.audioFiles[0] + '")\n';
      } else {
        // Sum multiple segment durations
        sh += varName + '=0\n';
        for (var ai = 0; ai < c.audioFiles.length; ai++) {
          sh += varName + '=$(echo "$' + varName + ' + $(ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 \\"' + c.audioFiles[ai] + '\\")" | bc)\n';
        }
      }
    }

    // Step 3: compute offsets
    sh += '\n# Step 3: Compute time offsets\n';
    sh += 'OFFSET_0=0\n';
    for (var ci = 1; ci < cards.length; ci++) {
      sh += 'OFFSET_' + ci + '=$(echo "';
      var terms = [];
      for (var pi = 0; pi < ci; pi++) terms.push('$DUR_' + pi);
      sh += terms.join(' + ');
      sh += '" | bc)\n';
    }

    // Step 4: build ffmpeg command
    // Collect cards that have images
    var imgCards = [];
    for (var ci = 0; ci < cards.length; ci++) {
      if (cards[ci].image) imgCards.push(ci);
    }

    sh += '\n# Step 4: Build slideshow\n';
    if (!imgCards.length) {
      sh += 'echo "No images attached to any cards. Nothing to do."\n';
      sh += 'exit 0\n';
    } else {
      // Input: audio + each image
      var inputs = '-i combined-audio.webm';
      for (var ii = 0; ii < imgCards.length; ii++) {
        inputs += ' -loop 1 -i "' + cards[imgCards[ii]].image + '"';
      }

      // Build filter_complex: each image is shown for its card's duration at its offset
      var filters = [];
      var prevLabel = '';
      for (var ii = 0; ii < imgCards.length; ii++) {
        var ci = imgCards[ii];
        var imgInput = ii + 1; // 0 is audio
        var scaleLabel = 'img' + ii;
        var outLabel = 'v' + ii;
        // Scale image to 1920x1080, pad to fit
        filters.push('[' + imgInput + ':v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1[' + scaleLabel + ']');

        if (ii === 0 && imgCards.length === 1) {
          // Single image — just use enable for timing
          filters.push('[' + scaleLabel + ']trim=duration=$DUR_' + ci + ',setpts=PTS-STARTPTS+$OFFSET_' + ci + '/TB[' + outLabel + ']');
        }
      }

      // Use concat with timed segments: create a black base, overlay each image at its time
      // Simpler approach: generate a video stream from images timed by duration
      // Use the xstack/overlay approach or a simpler filter per image

      // Reset filters — use a cleaner approach:
      // Create black background for full duration, then overlay each image at its time
      filters = [];
      filters.push('color=c=black:s=1920x1080:d=$TOTAL_DUR[base]');
      for (var ii = 0; ii < imgCards.length; ii++) {
        var ci = imgCards[ii];
        var imgInput = ii + 1;
        var scaledLabel = 'sc' + ii;
        filters.push('[' + imgInput + ':v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1[' + scaledLabel + ']');
      }
      // Chain overlays
      var currentBase = 'base';
      for (var ii = 0; ii < imgCards.length; ii++) {
        var ci = imgCards[ii];
        var outLabel = ii < imgCards.length - 1 ? 'tmp' + ii : 'vout';
        filters.push('[' + currentBase + '][sc' + ii + "]overlay=enable='between(t,$OFFSET_" + ci + ',$OFFSET_' + ci + '+$DUR_' + ci + ")'[" + outLabel + ']');
        currentBase = outLabel;
      }

      var filterStr = filters.join(';\n  ');

      sh += 'ffmpeg -y -loglevel error \\\n';
      sh += '  ' + inputs + ' \\\n';
      sh += '  -filter_complex "\\\n  ' + filterStr + '" \\\n';
      sh += '  -map "[vout]" -map 0:a \\\n';
      sh += '  -c:v h264 -c:a aac -b:a 256k \\\n';
      sh += '  -af "loudnorm=I=-16:LRA=11:TP=-1.5" \\\n';
      sh += '  -pix_fmt yuv420p -shortest \\\n';
      sh += '  "$OUTPUT"\n\n';
      sh += 'echo "Created: $OUTPUT"\n';
    }

    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(sh);
    return;
  }

  // Static files
  if (req.method === 'GET') {
    var safePath = path.normalize(url);
    var filePath = path.join(__dirname, safePath);
    if (!filePath.startsWith(__dirname)) { res.writeHead(403); res.end(); return; }
    serveFile(res, filePath);
    return;
  }

  res.writeHead(404);
  res.end('not found');
});

server.listen(PORT, function () {
  console.log('Plosive server on http://localhost:' + PORT);
});
