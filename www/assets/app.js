/* Live-stream viewer.
 *
 * - Polls the HLS playlist until the stream exists, then plays it.
 * - Safari / iOS use native HLS; other browsers use the self-hosted hls.js.
 * - If the stream drops (playlist gone, fatal error, or playback stalls),
 *   it tears the player down and goes back to polling, so playback resumes
 *   on its own when the stream returns.
 */
(function () {
	'use strict';

	var SRC = 'index.m3u8';          // relative to /<token>/
	var POLL_MS = 5000;              // how often to check while offline
	var START_TIMEOUT_MS = 20000;    // no picture this long after starting -> retry
	var STALL_MS = 20000;            // picture frozen this long -> retry
	// Native HLS (Safari, iPhone) never catches up by itself after a stall,
	// so the delay only grows during an event. We measure lag as
	// seekable.end - currentTime (no clock involved). While playing normally,
	// Safari sits about 2-4 s *past* the end of its seekable range (lag -2..-4,
	// measured on iOS 26 Simulator).
	//  - lag above NATIVE_CATCHUP_START_S: play slightly faster until lag is
	//    back below NATIVE_CATCHUP_STOP_S (pitch is preserved);
	//  - lag above NATIVE_SEEK_S (a long stall): jump to the seekable end,
	//    at most once per NATIVE_SEEK_COOLDOWN_MS, then catch up as above.
	// Speeding up is paused whenever less than NATIVE_MIN_BUFFER_S is buffered.
	var NATIVE_CATCHUP_START_S = -1;
	var NATIVE_CATCHUP_STOP_S = -3;
	var NATIVE_CATCHUP_RATE = 1.15;
	var NATIVE_SEEK_S = 8;
	var NATIVE_SEEK_COOLDOWN_MS = 30000;
	var NATIVE_MIN_BUFFER_S = 1.5;

	var player = document.getElementById('player');
	var video = document.getElementById('video');
	var titleEl = document.getElementById('overlay-title');
	var textEl = document.getElementById('overlay-text');
	var tapBtn = document.getElementById('tap-to-play');
	var unmuteBtn = document.getElementById('unmute');

	var MESSAGES = {
		waiting: ['The stream has not started yet',
			'This page will start playing on its own as soon as the stream begins. There is no need to refresh.'],
		connecting: ['Connecting…', 'The stream is starting.'],
		reconnecting: ['The stream was interrupted',
			'Reconnecting automatically. Please keep this page open.'],
		'needs-tap': ['The stream is live', 'Tap the button to start watching.'],
		unsupported: ['This browser cannot play the stream',
			'Please open this link in a current version of Safari, Chrome, Firefox or Edge.']
	};

	var ua = navigator.userAgent;
	var isIOS = /iP(hone|od|ad)/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
	var isSafari = /^((?!chrome|chromium|crios|fxios|edgios|android).)*safari/i.test(ua);
	var canNative = !!video.canPlayType('application/vnd.apple.mpegurl');
	var hlsjsOK = !!(window.Hls && window.Hls.isSupported());
	var mode = (canNative && (isIOS || isSafari)) ? 'native'
		: hlsjsOK ? 'hlsjs'
		: canNative ? 'native'
		: null;

	var hls = null;
	var generation = 0;      // bumps on every (re)start; stale callbacks are ignored
	var everPlayed = false;
	var wantSound = false;   // the viewer asked for sound once; keep it across reconnects
	var pollTimer = null;
	var watchdogTimer = null;
	var lastTime = 0;
	var lastProgressAt = 0;
	var startedAt = 0;
	var lastLiveSeekAt = 0;
	var liveSeeks = 0;

	function setState(state) {
		player.setAttribute('data-state', state);
		var m = MESSAGES[state];
		if (m) {
			titleEl.textContent = m[0];
			textEl.textContent = m[1];
		}
		tapBtn.hidden = state !== 'needs-tap';
		updateUnmute();
	}

	function updateUnmute() {
		unmuteBtn.hidden = !(player.getAttribute('data-state') === 'playing' && video.muted);
	}

	function jitter(ms) {
		// Spread many viewers' requests out instead of hitting the server in sync.
		return Math.round(ms * (0.75 + Math.random() * 0.5));
	}

	/* ---- offline: poll until the playlist exists ------------------------ */

	function schedulePoll(ms) {
		clearTimeout(pollTimer);
		pollTimer = setTimeout(poll, ms);
	}

	function poll() {
		fetch(SRC, { cache: 'no-store', credentials: 'omit' })
			.then(function (res) {
				if (res.ok) {
					start();
				} else {
					schedulePoll(jitter(POLL_MS));
				}
			})
			.catch(function () { schedulePoll(jitter(POLL_MS)); });
	}

	/* ---- online: play, and watch for problems -------------------------- */

	function start() {
		teardown();
		var gen = ++generation;
		setState(everPlayed ? 'reconnecting' : 'connecting');
		startedAt = Date.now();
		lastProgressAt = Date.now();
		lastTime = 0;

		if (mode === 'hlsjs') {
			var mediaRecoveries = 0;
			hls = new window.Hls({
				// Start ~3 segments (about 6 s with 2 s segments) behind live:
				// enough buffer for ordinary home and mobile connections.
				liveSyncDurationCount: 3,
				// If a viewer drifts further behind (e.g. after a stall),
				// catch up gently by playing up to 10% faster (pitch is kept)
				// instead of staying late for the rest of the event...
				maxLiveSyncPlaybackRate: 1.1,
				// ...and jump forward if more than 8 segments (~16 s) behind.
				liveMaxLatencyDurationCount: 8,
				manifestLoadingMaxRetry: 2,
				levelLoadingMaxRetry: 3,
				fragLoadingMaxRetry: 4,
				backBufferLength: 30
			});
			hls.on(window.Hls.Events.ERROR, function (_evt, data) {
				if (gen !== generation || !data.fatal) return;
				if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
					mediaRecoveries++;
					hls.recoverMediaError();
					return;
				}
				lost(gen);
			});
			hls.on(window.Hls.Events.MANIFEST_PARSED, function () {
				if (gen === generation) tryPlay(gen);
			});
			hls.loadSource(SRC);
			hls.attachMedia(video);
		} else {
			video.src = SRC;
			video.load();
			tryPlay(gen);
		}

		watchdogTimer = setInterval(function () { watchdog(gen); }, 2000);
	}

	function tryPlay(gen) {
		video.muted = !wantSound;
		var p = video.play();
		if (!p || !p.catch) return;
		p.catch(function () {
			if (gen !== generation) return;
			if (!video.muted) {
				// Autoplay with sound refused: fall back to muted autoplay.
				video.muted = true;
				video.play().catch(function () {
					if (gen === generation) setState('needs-tap');
				});
			} else {
				// Even muted autoplay refused (e.g. iOS Low Power Mode).
				setState('needs-tap');
			}
		});
	}

	function watchdog(gen) {
		if (gen !== generation) return;
		var state = player.getAttribute('data-state');
		var now = Date.now();
		if (state === 'needs-tap') return;
		if (state !== 'playing') {
			if (now - startedAt > START_TIMEOUT_MS) lost(gen);
			return;
		}
		if (video.paused) {
			// Paused by the viewer: not our problem, but don't count as stalled.
			lastProgressAt = now;
			return;
		}
		if (video.currentTime !== lastTime) {
			lastTime = video.currentTime;
			lastProgressAt = now;
		} else if (now - lastProgressAt > STALL_MS) {
			lost(gen);
			return;
		}
		if (mode === 'native') keepNearLive(now);
	}

	// Native HLS only: stay near the live edge (see NATIVE_CATCHUP_*).
	function keepNearLive(now) {
		if (video.paused || video.readyState < 3 || !video.seekable || !video.seekable.length) {
			setRate(1);
			return;
		}
		var end = video.seekable.end(video.seekable.length - 1);
		var lag = end - video.currentTime;
		var ahead = video.buffered.length ? video.buffered.end(video.buffered.length - 1) - video.currentTime : 0;
		if (lag > NATIVE_SEEK_S && now - lastLiveSeekAt > NATIVE_SEEK_COOLDOWN_MS) {
			lastLiveSeekAt = now;
			liveSeeks++;
			video.currentTime = end;
			return;
		}
		if (ahead < NATIVE_MIN_BUFFER_S || lag < NATIVE_CATCHUP_STOP_S) {
			setRate(1);
		} else if (lag > NATIVE_CATCHUP_START_S) {
			setRate(NATIVE_CATCHUP_RATE);
		}
	}

	function setRate(rate) {
		if (video.playbackRate !== rate) video.playbackRate = rate;
	}

	function lost(gen) {
		if (gen !== generation) return;
		teardown();
		generation++;
		setState(everPlayed ? 'reconnecting' : 'waiting');
		schedulePoll(jitter(2000));
	}

	function teardown() {
		clearInterval(watchdogTimer);
		watchdogTimer = null;
		video.playbackRate = 1;
		clearTimeout(pollTimer);
		if (hls) {
			hls.destroy();
			hls = null;
		}
		if (video.getAttribute('src')) {
			video.removeAttribute('src');
			video.load();
		}
	}

	/* ---- events ---------------------------------------------------------- */

	video.addEventListener('play', function () {
		// A viewer who paused comes back to the live picture, not to where
		// they paused (allow the correction right away).
		if (mode === 'native') lastLiveSeekAt = 0;
	});
	video.addEventListener('playing', function () {
		everPlayed = true;
		lastProgressAt = Date.now();
		setState('playing');
	});
	video.addEventListener('volumechange', function () {
		if (!video.muted && video.volume > 0) wantSound = true;
		updateUnmute();
	});
	video.addEventListener('error', function () {
		// Native HLS reports a dropped stream as a media error.
		if (mode === 'native' && video.getAttribute('src')) lost(generation);
	});
	video.addEventListener('ended', function () {
		lost(generation);
	});

	unmuteBtn.addEventListener('click', function () {
		wantSound = true;
		video.muted = false;
		video.play().catch(function () {});
	});
	tapBtn.addEventListener('click', function () {
		wantSound = true;
		video.muted = false;
		video.play().catch(function () {
			video.muted = true;
			video.play().catch(function () {});
		});
	});

	/* ---- optional diagnostics: add ?debug=1 to the page URL -------------
	 * Shows, on the page only, how far behind live playback is and which
	 * playback path is used. Nothing is sent anywhere. */

	function fmt(sec) {
		return (sec === null || isNaN(sec)) ? 'n/a' : sec.toFixed(1) + ' s';
	}

	function debugInfo() {
		var info = { path: mode === 'native' ? 'native HLS' : mode === 'hlsjs' ? 'hls.js' : 'none' };
		info.delay = null;      // wall clock minus the program time of the frame on screen
		if (mode === 'hlsjs' && hls && hls.playingDate) {
			info.delay = (Date.now() - hls.playingDate.getTime()) / 1000;
		} else if (mode === 'native' && video.getStartDate) {
			var start = video.getStartDate().getTime();
			if (!isNaN(start)) info.delay = (Date.now() - start) / 1000 - video.currentTime;
		}
		info.edge = null;       // distance to the newest media the player knows of
		if (video.seekable && video.seekable.length) {
			info.edge = video.seekable.end(video.seekable.length - 1) - video.currentTime;
		}
		info.buffer = null;
		if (video.buffered && video.buffered.length) {
			info.buffer = video.buffered.end(video.buffered.length - 1) - video.currentTime;
		}
		return info;
	}

	if (/(?:^|[?&])debug=1(?:&|$)/.test(location.search)) {
		var debugEl = document.createElement('pre');
		debugEl.className = 'debug';
		player.parentNode.insertBefore(debugEl, player.nextSibling);
		window.__liveDebug = debugInfo;  // for automated tests
		setInterval(function () {
			var d = debugInfo();
			debugEl.textContent = [
				'path:   ' + d.path + '   state: ' + player.getAttribute('data-state'),
				'delay:  ' + fmt(d.delay) + ' behind live (+ ~1 s upload)',
				'edge:   ' + fmt(d.edge) + ' behind newest segment',
				'buffer: ' + fmt(d.buffer) + '   rate: ' + video.playbackRate +
					(mode === 'native' ? '   live seeks: ' + liveSeeks : '')
			].join('\n');
		}, 1000);
	}

	if (!mode) {
		setState('unsupported');
		return;
	}
	setState('waiting');
	poll();
})();
