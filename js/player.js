
const isEmbedded = top != self
var queryString = new URLSearchParams(location.search)
var activeDoc;
var playbackError = null;
var lastUrlPromise = Promise.resolve(null)


const piperSubject = new rxjs.Subject()
const piperObservable = rxjs.defer(() => {
    createPiperFrame()
    return piperSubject
  })
  .pipe(
    rxjs.shareReplay({bufferSize: 1, refCount: false}),
    rxjs.tap(raisePiperFrame)
  )
const piperCallbacks = new rxjs.Subject()
const piperDispatcher = makeDispatcher("piper-host", {
  advertiseVoices({voices}, sender) {
    updateSettings({piperVoices: voices})
    piperSubject.next(sender)
  },
  onStart: args => piperCallbacks.next({type: "start", ...args}),
  onSentence: args => piperCallbacks.next({type: "sentence", ...args}),
  onParagraph: args => piperCallbacks.next({type: "paragraph", ...args}),
  onEnd: args => piperCallbacks.next({type: "end", ...args}),
  onError: args => piperCallbacks.next({type: "error", ...args}),
  audioPlay: args => audioPlayer.play(args.src, args.rate, args.volume),
  audioPause: () => audioPlayer.pause(),
  audioResume: () => audioPlayer.resume(),
})




const audioPlayer = immediate(() => {
  let current
  return {
    play(src, rate, volume) {
      if (current) current.playback.unsubscribe()
      const isBlob = src instanceof Blob
      const url = isBlob ? URL.createObjectURL(src) : src
      const playbackState$ = new rxjs.BehaviorSubject("resumed")
      return new Promise((fulfill, reject) => {
        current = {
          playbackState$,
          playback: playAudio(Promise.resolve(url), {rate, volume}, playbackState$).subscribe({
            complete: fulfill,
            error: reject
          })
        }
        if (isBlob) current.playback.add(() => URL.revokeObjectURL(url))
      })
    },
    pause() {
      if (current) current.playbackState$.next("paused")
    },
    resume() {
      if (current) current.playbackState$.next("resumed")
    }
  }
})


const fasttextSubject = new rxjs.Subject()
const fasttextObservable = rxjs.defer(() => {
    createFasttextFrame()
    return fasttextSubject
  })
  .pipe(
    rxjs.startWith(null),
    rxjs.shareReplay({bufferSize: 1, refCount: false})
  )
const fasttextDispatcher = makeDispatcher("fasttext-host", {
  onServiceReady(args, sender) {
    fasttextSubject.next(sender)
  }
})


window.addEventListener("message", event => {
  const send = message => event.source.postMessage(message, {targetOrigin: event.origin})

  piperDispatcher.dispatch(event.data, {
    sendRequest(method, args) {
      const id = String(Math.random())
      send({from: "piper-host", to: "piper-service", type: "request", id, method, args})
      return piperDispatcher.waitForResponse(id)
    }
  }, send)

  fasttextDispatcher.dispatch(event.data, {
    sendRequest(method, args) {
      const id = String(Math.random())
      send({from: "fasttext-host", to: "fasttext-service", type: "request", id, method, args})
      return fasttextDispatcher.waitForResponse(id)
    }
  }, send)
})


const idleSubject = new rxjs.BehaviorSubject(true)

if (queryString.has("autoclose")) {
  rxjs.combineLatest(
    idleSubject,
    piperSubject.pipe(rxjs.startWith(null))
  ).pipe(
    rxjs.switchMap(([isIdle, piper]) =>
      rxjs.iif(
        () => isIdle,
        rxjs.timer(queryString.get("autoclose") == "long" || piper ? 15*60*1000 : 5*60*1000),
        rxjs.EMPTY
      )
    )
  ).subscribe(closePlayer)
}


var messageHandlers = {
  playText: playText,
  playTab: playTab,
  stop: stop,
  pause: pause,
  resume: resume,
  getPlaybackState: getPlaybackState,
  forward: forward,
  rewind: rewind,
  seek: seek,
  close: closePlayer,
  shouldPlaySilence: shouldPlaySilence.bind({}),
  startPairing: () => phoneTtsEngine.startPairing(),
  isPaired: () => phoneTtsEngine.isPaired(),
  managePiperVoices,
  getLastUrl: () => lastUrlPromise,
  seekToOrigText: async function(origTextIndex) {
    if (!activeDoc) return;
    var speech = await activeDoc.getActiveSpeech();
    if (speech && speech.seekToOrigText) speech.seekToOrigText(origTextIndex);
  },
}

//A player tab restored by the browser (Firefox for Android loads it only when tapped,
//until then it is invisible to tabs.query) must not run as a second player (#25).
startPlayer()

async function startPlayer() {
  if (await isOtherPlayerRunning()) {
    console.info("Another player is already running, closing this player tab (#25)")
    //check in anyway, so a pending injectPlayer() doesn't hang
    checkIn()
    try {
      const thisTab = await brapi.tabs.getCurrent()
      await brapi.tabs.remove(thisTab.id)
    }
    catch (err) {
      console.error("Cannot close duplicate player tab", err)
      registerMessageListener("player", messageHandlers)
    }
  }
  else {
    registerMessageListener("player", messageHandlers)
    checkIn()
  }
}

async function isOtherPlayerRunning() {
  //opener tabs (Opera locked-fullscreen fallback) replace a player that cannot play
  if (isEmbedded || queryString.has("opener")) return false
  //peek: don't clear the other player's pending playbackError;
  //no receiver ("Could not establish connection") or no answer both mean no other player
  const result = await brapi.runtime.sendMessage({dest: "player", method: "getPlaybackState", args: [{peek: true}]})
    .catch(err => {
      if (!/^Could not establish/.test(err.message)) console.warn("Player check failed", err)
      return null
    })
  if (result && result.error) console.warn("Player check failed", result.error)
  return !!(result && result.state)
}

function checkIn() {
  if (queryString.has("opener")) {
    brapi.runtime.sendMessage({dest: queryString.get("opener"), method: "playerCheckIn"})
      .catch(console.error)
  } else {
    bgPageInvoke("playerCheckIn")
      .catch(console.error)
  }
}

document.addEventListener("DOMContentLoaded", initialize)



async function initialize() {
  setI18nText()

  $("#hidethistab-link")
    .toggle(canUseEmbeddedPlayer() && !(await getSettings()).useEmbeddedPlayer)
    .click(function() {
      $("#dialog-backdrop, #hidethistab-dialog").show()
    })

  $("#hidethistab-dialog .btn, #hidethistab-dialog .close")
    .click(function(event) {
      $("#dialog-backdrop, #hidethistab-dialog").hide()
      if ($(event.target).is(".btn-ok")) {
        updateSettings({useEmbeddedPlayer: true})
          .then(() => window.close())
          .catch(console.error)
      }
    })
}

function playText(text, opts) {
  opts = opts || {}
  playbackError = null
  if (!activeDoc) {
    openDoc(new SimpleSource(text.split(/(?:\r?\n){2,}/), {lang: opts.lang}), function(err) {
      if (err) playbackError = err
    })
  }
  const doc = activeDoc
  return activeDoc.play()
    .catch(function(err) {
      if (doc == activeDoc) {
        handleError(err);
        closeDoc();
      }
      throw err;
    })
}

function playTab() {
  playbackError = null
  if (!activeDoc) {
    openDoc(new TabSource(), function(err) {
      if (err) playbackError = err
    })
  }
  const doc = activeDoc
  return activeDoc.play()
    .catch(function(err) {
      if (doc == activeDoc) {
        handleError(err);
        closeDoc();
      }
      throw err;
    })
}

function stop() {
  if (activeDoc) {
    activeDoc.stop();
    closeDoc();
  }
  return true;
}

function pause() {
  if (activeDoc) return activeDoc.pause().finally(() => { syncMediaSession() });
  else return Promise.resolve();
}

function resume() {
  if (activeDoc) return activeDoc.play().finally(() => { syncMediaSession() })
  else return Promise.resolve()
}

function getPlaybackState(opts) {
  const peek = opts && opts.peek
  if (activeDoc) {
    return Promise.all([activeDoc.getState(), activeDoc.getActiveSpeech()])
      .then(function(results) {
        return {
          state: results[0],
          speechInfo: results[1] && results[1].getInfo(),
          playbackError: errorToJson(playbackError),
        }
      })
      .finally(() => {
        if (!peek) playbackError = null
      })
  }
  else {
    return {
      state: "STOPPED",
      playbackError: errorToJson(playbackError),
    }
  }
}

function openDoc(source, onEnd) {
  activeDoc = new Doc(source, function(err) {
    handleError(err);
    closeDoc();
    if (typeof onEnd == "function") onEnd(err);
  })
  idleSubject.next(false)
  lastUrlPromise = Promise.resolve(source.getUri())
  syncMediaSession()
}

function closeDoc() {
  if (activeDoc) {
    activeDoc.close();
    activeDoc = null;
    idleSubject.next(true)
    sendHighlightToContent("clearHighlight", [])
    lastHighlightedIndex = null
    getSilenceTrack().stop()
  }
  syncMediaSession()
}

var lastHighlightedIndex = null;

setInterval(async function() {
  try {
    if (!activeDoc) return;
    var settings = await brapi.storage.local.get("showHighlighting");
    if (Number(settings.showHighlighting) != 3) return;
    var speech = await activeDoc.getActiveSpeech();
    if (!speech) return;
    var info = speech.getInfo();
    var origIdx = info.position.originalTextIndex;
    if (origIdx != null && origIdx !== lastHighlightedIndex) {
      lastHighlightedIndex = origIdx;
      sendHighlightToContent("highlightBlock", [origIdx]);
    }
  } catch(e) {}
}, 500);

// Remember the reading position (first sentence of the current chunk) so the
// next start on this page can resume there.
var lastSavedPosition = null;

setInterval(async function() {
  try {
    if (!activeDoc || !activeDoc.getResumeUrl) return;
    var url = activeDoc.getResumeUrl();
    if (!url) return;
    var speech = await activeDoc.getActiveSpeech();
    if (!speech || await speech.getState() != "PLAYING") return;
    var info = speech.getInfo();
    var idx = info.position.index;
    // chunk 0 is where this run started — nothing new to remember
    if (!idx || !info.texts[idx]) return;
    var text = info.texts[idx];
    var sents = raSentenceSplitter.splitWithOffsets(text);
    text = (sents.length ? sents[0].text : text).replace(/\s+/g, " ").trim();
    if (text.length < 3 || url + "\n" + text == lastSavedPosition) return;
    lastSavedPosition = url + "\n" + text;
    await saveReadPosition(url, text);
  } catch(e) {}
}, 2000);

// Media Session: title/site on the lock screen and OS media controls; media
// keys and lock-screen buttons go through the same functions as the popup.
// Without it Firefox for Android ends its media session at every chunk end and
// may not restart it (foreground service) while the screen is locked.
const mediaSession = navigator.mediaSession
var mediaSessionKey = null;

if (mediaSession) {
  // play only from pause: Doc.play() while a chunk is loading would start a second read
  const playIfPaused = async () => { if (activeDoc && await activeDoc.getState() == "PAUSED") return resume() }
  const actions = {play: playIfPaused, pause: pause, stop: stop, nexttrack: forward, previoustrack: rewind}
  for (const [action, fn] of Object.entries(actions)) {
    try {
      mediaSession.setActionHandler(action, () => { Promise.resolve().then(fn).catch(console.error) })
    } catch(e) {
      console.warn("mediaSession action not supported:", action, e)
    }
  }
}

// Set once this tab may play audio (autoplay permission granted). Before that,
// starting the silence track would fail and leave it stuck in PLAYING.
var audioUnlocked = false;

// Keeps media session and silence track in sync with the playback state. The
// silence track runs while reading (also while the next chunk is loading) so
// Android keeps the CPU awake with the screen locked; on pause it runs out
// after 15 s (see playAudioHere).
async function syncMediaSession() {
  try {
    if (!activeDoc) {
      if (mediaSession && mediaSession.playbackState != "none") {
        mediaSession.playbackState = "none";
        mediaSession.metadata = null;
      }
      mediaSessionKey = null;
      return;
    }
    var doc = activeDoc;
    var state = await doc.getState();
    if (doc != activeDoc) return;
    if (state == "PAUSED") getSilenceTrack().stop();
    else if (audioUnlocked) getSilenceTrack().start();
    if (!mediaSession) return;
    mediaSession.playbackState = state == "PAUSED" ? "paused" : "playing";
    var info = doc.getInfo();
    if (!info) return;
    var key = info.url + "\n" + info.title;
    if (key == mediaSessionKey) return;
    mediaSessionKey = key;
    var extName = brapi.i18n.getMessage("extension_name");
    mediaSession.metadata = new MediaMetadata({
      title: info.title || extName,
      artist: hostnameOf(info.url),
      album: extName,
      artwork: [{src: brapi.runtime.getURL("img/icon.png"), sizes: "640x640", type: "image/png"}],
    });
  } catch(e) {
    console.error(e);
  }
}

function hostnameOf(url) {
  try {
    var u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.hostname : "";
  } catch(e) {
    return "";
  }
}

setInterval(syncMediaSession, 1000);

// Tab that received the last highlightBlock. clearHighlight goes there, not to
// sourceUri: when a new tab starts, sourceUri already points at the new tab
// before the old doc is closed, which left highlight + control bar behind.
var highlightTabId = null;

async function sendHighlightToContent(method, args) {
  try {
    var tabId;
    if (method == "clearHighlight") {
      tabId = highlightTabId;
      highlightTabId = null;
      if (tabId == null) return;
    }
    else {
      var data = await brapi.storage.local.get("sourceUri");
      if (!data.sourceUri || !data.sourceUri.startsWith("contentscript:")) return;
      tabId = Number(data.sourceUri.substr(14));
      highlightTabId = tabId;
    }
    await brapi.tabs.sendMessage(tabId, {dest: "contentScript", method: method, args: args});
  } catch(e) {}
}

function forward() {
  if (activeDoc) return activeDoc.forward();
  else return Promise.reject(new Error("Can't forward, not active"));
}

function rewind() {
  if (activeDoc) return activeDoc.rewind();
  else return Promise.reject(new Error("Can't rewind, not active"));
}

function seek(n) {
  if (activeDoc) return activeDoc.seek(n);
  else return Promise.reject(new Error("Can't seek, not active"));
}

function closePlayer() {
  if (top == self) window.close()
  else location.href = "about:blank"
}

function handleError(err) {
  if (err) {
    var code = /^{/.test(err.message) ? JSON.parse(err.message).code : err.message;
    reportError(err);
  }
}

function reportError(err) {
  if (err && err.stack) {
    var details = err.stack;
    if (!details.startsWith(err.name)) details = err.name + ": " + err.message + "\n" + details;
    console.error(details)
  }
}

function playAudio(urlPromise, options, playbackState$) {
  return playAudioHere(requestAudioPlaybackPermission().then(() => urlPromise), options, playbackState$)
}

// Runs once per player tab. Firefox's autoplay blocking ("Block Audio and Video",
// or audible autoplay blocked) rejects play() with NotAllowedError until the page
// gets a user gesture — then the dialog waits for a click on "Allow", which counts
// as one and unblocks every later play() in this tab. A failure isn't cached, so
// the next read asks again. Afterwards (also on failure) it returns to the tab that
// was visible at start, unless the player tab already was (e.g. Piper voice manager).
// Firefox for Android gives every tab its own window, so the window query finds
// none; fall back to the active tab of the last focused window (#22).
var requestAudioPlaybackPermission = (function() {
  let granted = null
  return () => granted || (granted = request().catch(err => { granted = null; throw err }))

  async function request() {
    const thisTab = await brapi.tabs.getCurrent()
    const prevTab = await brapi.tabs.query({windowId: thisTab.windowId, active: true}).then(tabs => tabs[0])
    const returnTab = thisTab.active ? null : prevTab || await getActiveTab()
    const returnTabId = returnTab && returnTab.id != thisTab.id ? returnTab.id : null
    const dialog = $("#dialog-backdrop, #audio-playback-permission-dialog")
    try {
      await brapi.tabs.update(thisTab.id, {active: true})
      dialog.show()
      const playSilence = () => new Audio(brapi.runtime.getURL("sound/silence.mp3")).play()
      try {
        await playSilence()
      }
      catch (err) {
        if (!err || err.name != "NotAllowedError") throw err
        await new Promise((fulfill, reject) => {
          $("#audio-playback-permission-dialog .btn-primary").off("click").one("click", () => playSilence().then(fulfill, reject))
          $("#audio-playback-permission-dialog .close").off("click").one("click", () => reject(new Error("Audio playback blocked by the browser's autoplay setting")))
        })
      }
      audioUnlocked = true
    }
    finally {
      dialog.hide()
      if (returnTabId) await brapi.tabs.update(returnTabId, {active: true}).catch(console.warn)
    }
  }
})()

async function shouldPlaySilence(providerId) {
  const should = await getPlaybackState().then(x => x.state == "PLAYING")
  const now = Date.now()
  if (providerId == this.providerId) {
    this.nextExpectedCheckIn = now + (now - this.lastCheckIn)
    this.lastCheckIn = now
    return should
  }
  else {
    if (now < this.nextExpectedCheckIn) {
      return false
    }
    else {
      this.providerId = providerId
      this.lastCheckIn = now
      return should
    }
  }
}

function managePiperVoices() {
  if (isEmbedded) {
    return "POPOUT"
  }
  else {
    rxjs.firstValueFrom(piperObservable)
      .catch(console.error)
    brapi.tabs.getCurrent()
      .then(tab => Promise.all([
        brapi.windows && brapi.windows.update(tab.windowId, {focused: true}),
        brapi.tabs.update(tab.id, {active: true})
      ]))
      .catch(console.error)
    return "OK"
  }
}

function createPiperFrame() {
  const f = document.createElement("iframe")
  f.id = "piper-frame"
  f.src = "https://piper.ttstool.com/"
  f.allow = "cross-origin-isolated"
  f.style.position = "absolute"
  f.style.left =
  f.style.top = "0"
  f.style.width =
  f.style.height = "100%"
  f.style.borderWidth = "0"
  document.body.appendChild(f)
}

function raisePiperFrame() {
  const maxZ = $('iframe').get().reduce((max, f) => Math.max(max, Number(f.style.zIndex) || 0), 0)
  $('#piper-frame').css('z-index', maxZ + 1)
}


function createFasttextFrame() {
  const f = document.createElement("iframe")
  f.id = "fasttext-frame"
  f.src = "https://ttstool.com/fasttext/index.html"
  f.allow = "cross-origin-isolated"
  f.style.display = "none"
  document.body.appendChild(f)
}
