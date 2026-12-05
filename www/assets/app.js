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
		}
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

	if (!mode) {
		setState('unsupported');
		return;
	}
	setState('waiting');
	poll();
})();
