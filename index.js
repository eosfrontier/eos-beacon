const express = require('express');
const app = express();
const http = require('http').Server(app);
const io = require('socket.io')(http);
const fs = require('fs');
const globalSettings = require('./config.js');
const path = require('path');
const catalogue = require('./catalogue.js');


app.set('view engine', 'ejs');

// Defaults
const port = process.env.PORT || globalSettings.sys.port;

const defaultSecurityLevel = globalSettings.data.defaultSecurityLevel || 'Code green - All clear';

const defaultAppName = globalSettings.cfg.appname || 'BEACON';
const defaultAppDescription = globalSettings.cfg.appdescription || 'broadcasting & information services. Powered by EOS IT.';
const defaultAppTagline = globalSettings.cfg.tagline || 'Have a productive day.';
const defaultICDateEnabled = globalSettings.sys.ICDateEnabled || false;
const defaultYearOffset = globalSettings.sys.yearOffset || 0;


const applicationState = {
  countClients: 0,
  alertLevel: defaultSecurityLevel,
  lastBC: 'bcdefault',
  portalStatus: 'ok',
  orbStatus: 'active',
  voiceEnabled: globalSettings.sys.voiceEnabled,
  appName: defaultAppName,
  appDescription: defaultAppDescription,
  appTagline: defaultAppTagline,
  ICDateEnabled: globalSettings.sys.ICDateEnabled,
};

// Init: routing
if (globalSettings.sys.voiceEnabled) {
  express.static.mime.define({ 'audio/ogg;codec=opus': ['opus'] });
}
app.use(express.static('public'));
app.use(express.static('_includes'));
app.get('/', (req, res) =>
  res.sendFile('index.html', { root: __dirname + '/public/' })
);
/* The video broadcasts, for the browser code (functions.js) that turns them into broadcast objects. */
app.get('/get-video-broadcasts', (req, res) => res.json(catalogue.videoBroadcasts()));

/* Every broadcast with the sound its page plays, for clients that don't run broadcasts.js (such as the phone app). */
app.get('/api/broadcasts', (req, res) => res.json(catalogue.allBroadcasts()));

app.get('*', (req, res) =>
  res.sendFile('404.html', { root: __dirname + '/public/' })
);

// Init: FlavorText
http.listen(port, () => {
  console.log('\n..\n..');
  console.log('// ' + globalSettings['cfg']['appname'] + ' ////////////');
  console.log('# Initialising ..');
  console.log('# Loading dependancies ..');
  console.log('-------------------------');
  // console.log('# CONNECT DEVICES//USERS TO :');
  // console.log(' ? External IP :\n\t- ' + globalSettings.sys.localaddress);
  // console.log(
  //   ' ? Internal IP :\n\t- localhost:' + port + '\n\t- ' + '127.0.0.1:' + port
  // );
  // console.log('-------------------------');
  console.log(
    'THANK YOU FOR USING ' +
    globalSettings.cfg.appname +
    ' INFORMATION & BROADCASTING SERVICES'
  );
  catalogue.checkPages();
});

const sanitizeUserString = (str) =>
  str.replace(/[`~$^&*_|=;'",<>\{\}\[\]\\\/]/gi, '');
const syncAppState = () => io.emit('updateDynamicData', applicationState);
const syncConnectionCounter = () => {
  applicationState.countClients = io.engine.clientsCount;
  syncAppState();
};

/*
  Commands (broadcasts, alert level, portal and canopy status, reset, audio and PA) are only accepted
  from a connection that logged in with a code from config.js. The admin panel, and a screen with the
  admin panel's login cookie (for its PA button), log in again by themselves after every (re)connect.
  Setting SYSTEM_SETTINGS.controlRequiresLogin to false in config.js switches the check off.
*/
const controlRequiresLogin = globalSettings.sys.controlRequiresLogin !== false;

const isLoggedIn = (socket, command) => {
  if (!controlRequiresLogin || socket.data.rank > 0) return true;
  console.log(`(!) refused '${command}': connection ${socket.id} is not logged in`);
  return false;
};

/*
  The active broadcast, by the same rule the screens follow (broadCast() in functions.js): a broadcast
  takes over when its priority is at least the active one's, and priority 99 (bcreset) counts as 1
  once it's shown. Lower broadcasts are dropped here, so every broadcastReceive is the new active one.
  A broadcast with a duration ends on the server: when the time is up, it sends bcreset, once. (The
  screens used to send that reset themselves, one per screen, and a newer broadcast didn't stop the
  older one's timer, so lastBC could fall back to bcdefault under an active alert.)
*/
let activePriority = 1;
let expiryTimer = null;

const sendBroadcast = (input) => {
  // Only the five broadcast fields are passed on, with the blanks filled in as broadCast() does.
  const broadcast = {
    title: input.title == null ? 'Untitled Broadcast' : String(input.title),
    file: input.file,
    priority: input.priority == null ? 1 : input.priority,
    duration: input.duration == null ? '0' : input.duration,
    colorscheme: input.colorscheme == null ? '0' : String(input.colorscheme),
  };
  const priority = Number(broadcast.priority);
  const duration = Number(broadcast.duration);

  if (!(priority > 0) || isNaN(duration) || !catalogue.pageExists(broadcast.file)) {
    console.log(`[broadcast] refused => ${broadcast.title}: no page '${broadcast.file}', or a bad priority or duration`);
    return;
  }
  if (priority < activePriority) {
    console.log(`[broadcast] not shown => ${broadcast.title}: priority ${priority} is below the active ${activePriority}`);
    return;
  }

  clearTimeout(expiryTimer);
  expiryTimer = null;
  activePriority = priority === 99 ? 1 : priority;
  // lastBC is the page's name without its folder: 'hostiles/bchostileinside' -> 'bchostileinside'
  applicationState.lastBC = broadcast.file.split('/').pop();
  // (A timer of more than 2^31 ms, about 24 days, would fire at once: such a broadcast stays until cleared.)
  if (duration > 0 && duration <= 2147483647) {
    expiryTimer = setTimeout(() => {
      expiryTimer = null;
      console.log('=> broadcast duration is over: back to standby.');
      sendBroadcast(catalogue.resetBroadcast());
    }, duration);
  }
  syncAppState();

  // Clients only get the broadcasts that take over. The page's sound (clip and repeat count) is added
  // for clients that don't load the page, such as the phone app.
  const sound = catalogue.soundFor(broadcast.file) || { sound: null, repeat: 0 };
  io.emit('broadcastReceive', Object.assign(broadcast, sound));
  console.log(`[broadcast] sent => ${broadcast.title}`);
};

/* Longest PA recording the server stores: about 8 minutes of opus. */
const PA_MAX_BYTES = 2 * 1024 * 1024;

io.on('connection', (socket) => {
  socket.data.rank = 0;
  syncConnectionCounter();
  console.log(`\t[IO] ${applicationState.countClients} active client(s).`);

  // initial configdata
  setTimeout(() => socket.emit('startConfig', port, defaultAppName, defaultAppDescription, defaultAppTagline, defaultICDateEnabled, defaultYearOffset), 1000);

  socket.on('updateSecurity', (input) => {
    if (!isLoggedIn(socket, 'updateSecurity') || typeof input !== 'string') return;
    const _str = sanitizeUserString(input);
    applicationState['alertLevel'] = _str;
    syncAppState();
    console.log('[secLVL] level => ' + _str);
  });

  socket.on('updatePortalStatus', (input) => {
    if (!isLoggedIn(socket, 'updatePortalStatus') || typeof input !== 'string') return;
    const _str = sanitizeUserString(input);
    applicationState['portalStatus'] = _str;
    syncAppState();
    io.emit('portalfrontend');
    console.log('[portal] status => ' + _str);
  });

  socket.on('updateOrbStatus', (input) => {
    if (!isLoggedIn(socket, 'updateOrbStatus') || typeof input !== 'string') return;
    const _str = sanitizeUserString(input);
    applicationState.orbStatus = _str;
    syncAppState();
    io.emit('orbDivFlash');
    console.log('[orb] status => ' + _str);
  });

  // FORCE RESET ::
  socket.on('forceReset', () => {
    if (!isLoggedIn(socket, 'forceReset')) return;
    clearTimeout(expiryTimer);
    expiryTimer = null;
    activePriority = 1;
    applicationState['lastBC'] = 'bcdefault';
    applicationState['alertLevel'] = defaultSecurityLevel;
    io.emit('F5');
    console.log('[admin] command => FORCE_RESET');
  });

  socket.on('requestDynamicData', () => syncConnectionCounter());

  socket.on('broadcastSend', (value) => {
    if (!isLoggedIn(socket, 'broadcastSend')) return;
    if (!value || typeof value !== 'object' || typeof value.file !== 'string') {
      console.log('(!) ignored a broadcast without a page');
      return;
    }
    sendBroadcast(value);
  });

  socket.on('disconnect', () => {
    console.log(`\t[IO] ${applicationState.countClients} active client(s).`);
    syncConnectionCounter();
  });

  /* Logs this connection in (or out, with a wrong code). The code itself never goes to the log. */
  socket.on('auth', (keycode) => {
    const account = globalSettings.accounts.find((acc) => acc.logincode == keycode);

    if (account) {
      socket.data.rank = Number(account.loginRank) || 0;
      console.log(`(i) login with rank ${account.loginRank} (connection ${socket.id})`);
      socket.emit('authTrue', keycode, account.loginRank);
    } else {
      socket.data.rank = 0;
      console.log(`(!) failed login (connection ${socket.id})`);
      socket.emit('authFalse');
    }
  });

  /* broadcast from adminpanel to index.js. Sends a "play this file!" request to every connected client. */
  socket.on('broadcastAudio', (audiofile) => {
    if (!isLoggedIn(socket, 'broadcastAudio') || typeof audiofile !== 'string') return;
    console.log('[audio] => file: ' + audiofile);
    io.emit('playAudioFile', audiofile);
  });



  // optional/legacy PA functionality
  if (globalSettings.sys.voiceEnabled) {

    /* getMedia: function to automatically read audio files into pushable buttons, caused by the adminpanel when logging in with sufficient rights. */
    socket.on('getMedia', () => {
      var miscAudio = [];

      if (fs.existsSync('./public/sounds/audio-misc')) {
        fs.readdir('./public/sounds/audio-misc', (err, files) => {
          if (err) return;
          files.forEach((file) => {
            miscAudio.push(file);
          });
          socket.emit('sendMediaMisc', miscAudio);
        });
      }
    });

    var pa_name = null;
    var pa_bytes = 0;
    var pa_folder = './public/sounds/audio-pa/';

    /* Removes PA recordings older than a minute. */
    const cleanUpOldPA = () => {
      fs.readdir(pa_folder, function (err, files) {
        if (err) {
          console.log('PA cleanup readdir error: ' + err);
          return;
        }
        var cleantime = new Date(new Date().getTime() - 60000);
        files.forEach(function (file) {
          var filePath = pa_folder + file;
          fs.stat(filePath, function (err, stat) {
            if (err) {
              console.log('PA cleanup stat error: ' + err);
              return;
            }
            if (stat.ctime < cleantime) {
              console.log('[PA] unlinking', filePath, stat.ctime, cleantime);
              fs.unlink(filePath, function (err) {
                if (err) {
                  console.log('PA cleanup unlink error: ' + err);
                }
              });
            }
          });
        });
      });
    };

    socket.on('startPA', function () {
      if (!isLoggedIn(socket, 'startPA')) return;
      try {
        fs.mkdirSync(pa_folder, { recursive: true });
      } catch (err) {
        console.log('PA folder error: ' + err);
        return;
      }
      cleanUpOldPA();
      pa_name =
        'PA-' +
        socket.id +
        '-' +
        new Date().toISOString().substring(11, 23).replace(/[:.]/g, '');
      pa_bytes = 0;
    });
    socket.on('uploadPA', function (data) {
      if (!isLoggedIn(socket, 'uploadPA') || pa_name === null || !Buffer.isBuffer(data)) return;
      if (pa_bytes + data.length > PA_MAX_BYTES) {
        if (pa_bytes <= PA_MAX_BYTES) console.log('(!) PA recording too long, the rest is dropped: ' + pa_name);
        pa_bytes = PA_MAX_BYTES + 1;
        return;
      }
      pa_bytes += data.length;
      fs.appendFile(pa_folder + pa_name + '.opus', data, function (err) {
        if (err) console.log('PA write error: ' + err);
      });
    });
    socket.on('broadcastPA', function () {
      if (!isLoggedIn(socket, 'broadcastPA') || pa_name === null) return;
      console.log('[audio] => PA: ' + pa_name);
      io.emit('playAudioFile', '/audio-pa/' + pa_name + '.opus');
    });
  }

});
