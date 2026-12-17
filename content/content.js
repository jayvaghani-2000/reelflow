/*
 * ReelFlow (internally "Reel Seeker") — player controls and downloads for
 * Instagram on the web.
 *
 * Instagram removes native <video> controls, so we overlay our own control bar
 * that binds to whichever reel video is currently active (playing / most
 * visible). The bar tracks the video's on-screen position each frame.
 *
 * Everything lives in a Shadow DOM so Instagram's CSS can't touch it.
 */
(function () {
  "use strict";

  // Run in the top frame or in our side panel's iframe — but not in IG's
  // public embed frames (instagram.com/.../embed/ on third-party sites).
  if (window.top !== window.self && /\/embed(\/|$)/.test(location.pathname))
    return;
  if (window.__reelSeekerLoaded) return;
  window.__reelSeekerLoaded = true;

  const BAR_H = 44;
  // Below this bar width the inline track shrinks to a stub, so the bar
  // switches to two rows: the controls, then a full-width track along the
  // very bottom edge. The track row is thin enough to pass underneath
  // Instagram's audio button, which stays level with the controls row.
  const COMPACT_W = 420;
  const TRACK_ROW_H = 12;
  const COMPACT_CTRL_H = 30;
  const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  const HOLD_SPEED = 2;
  const HOLD_DELAY_MS = 400;

  // ---- URL reporting --------------------------------------------------
  // The side panel hosts us in a cross-origin iframe, so it cannot read our
  // location — postMessage is the only channel out. Driven from the rAF loop
  // rather than its own timer: it is a string compare per frame, and it means
  // Instagram's SPA navigations (which never reload the page) are reported
  // just like full loads.
  const inFrame = window.parent !== window;
  let lastHref = "";
  let urlChangedAt = 0;
  function reportUrl() {
    if (!inFrame || location.href === lastHref) return;
    lastHref = location.href;
    urlChangedAt = performance.now();
    try {
      // "*" as the target: the parent is an extension page whose origin we
      // can't know here. The only thing disclosed is the URL of the page
      // doing the framing, which the framer already chose.
      window.parent.postMessage({ __reelSeeker: "url", href: lastHref }, "*");
    } catch (e) {}
  }

  // ---- Broken-layout detection ------------------------------------------
  // Instagram chooses its layout when the document loads and keeps that choice
  // for the whole SPA session. A frame that booted narrow therefore stays in
  // the mobile layout — no next-reel arrows — even after the panel is widened,
  // because in-app navigation never re-requests the document. Only a real load
  // re-measures.
  //
  // Panel width can't tell us this happened (the frame may have booted narrow
  // and been widened since), so look for the arrows themselves: on a reel URL,
  // if they haven't appeared shortly after the URL settled, ask the panel to
  // re-boot. Signalled at most once per URL, so it can never become a loop.
  const LAYOUT_GRACE_MS = 2500;
  let reloadAskedFor = "";

  function hasNextReelArrow() {
    return !!(
      document.querySelector('div[aria-label="Navigate to next reel"]') ||
      document.querySelector('[aria-label*="next reel" i][role="button"]')
    );
  }

  function checkLayout() {
    if (!inFrame) return;
    if (!/^\/reels\//.test(location.pathname)) return;
    if (reloadAskedFor === location.href) return;
    // Give Instagram time to render before judging the layout broken.
    if (performance.now() - urlChangedAt < LAYOUT_GRACE_MS) return;
    if (hasNextReelArrow()) return;
    reloadAskedFor = location.href;
    try {
      window.parent.postMessage(
        { __reelSeeker: "needsReload", href: location.href },
        "*",
      );
    } catch (e) {}
  }

  // ---- Full-bleed reel detection ------------------------------------------
  // SPA-navigating to /reels/ sometimes renders the reel unconstrained — the
  // video fills the whole viewport instead of the 9:16 column. Like the
  // stuck-mobile-layout case, only a real document load fixes it. In the
  // desktop layout the reel column never comes close to the full viewport
  // width, so a video wider than 70% of it (persisting past a grace period)
  // is a reliable symptom. One reload per URL, so it can never loop.
  const FULL_BLEED_GRACE_MS = 1500;
  let fullBleedSince = 0;
  let fullBleedReloaded = "";

  function checkReelLayout(v) {
    if (
      !v ||
      window.innerWidth < 770 ||
      !/^\/reels?(\/|$)/.test(location.pathname)
    ) {
      fullBleedSince = 0;
      return;
    }
    const r = v.getBoundingClientRect();
    if (r.width <= window.innerWidth * 0.7) {
      fullBleedSince = 0;
      return;
    }
    const now = performance.now();
    if (!fullBleedSince) {
      fullBleedSince = now;
      return;
    }
    if (now - fullBleedSince < FULL_BLEED_GRACE_MS) return;
    if (fullBleedReloaded === location.href) return;
    fullBleedReloaded = location.href;
    if (inFrame) {
      try {
        window.parent.postMessage(
          { __reelSeeker: "needsReload", href: location.href },
          "*"
        );
      } catch (e) {}
    } else {
      location.reload();
    }
  }

  // ---- Side panel: keep IG's left nav rail collapsed --------------------
  // In the panel, hovering the nav rail expands it over the content. Two
  // defenses: (1) swallow every hover-family event whose target is anywhere
  // in the nav's outer container, at capture phase, before IG's listeners
  // see them; (2) each frame, if the rail's inline width grew anyway, snap
  // it back to 72px — this also un-sticks a rail that got stuck open.
  // Clicks are separate events and still work.
  const NAV_RAIL_W = "72px";
  let navRoot = null;
  let navRail = null;
  let navAt = 0;
  function findNav() {
    const now = performance.now();
    if (navAt && now - navAt < 2000 && navRoot && navRoot.isConnected) return;
    navAt = now;
    navRoot = null;
    navRail = null;
    const reels = document.querySelector('a[href="/reels/"]');
    if (!reels) return;
    // The rail is the first ancestor of the Reels nav link with an inline
    // width (72px collapsed); the root is the whole nav region around it.
    let el = reels.parentElement;
    while (el && el !== document.body) {
      if (el.style && el.style.width) {
        navRail = el;
        break;
      }
      el = el.parentElement;
    }
    navRoot = reels.closest('div[tabindex="-1"]') || navRail;
  }
  function keepNavCollapsed() {
    if (!inFrame) return;
    findNav();
    if (navRail) {
      const w = parseFloat(navRail.style.width);
      if (w && w > 100) navRail.style.width = NAV_RAIL_W;
    }
  }
  if (inFrame) {
    [
      "mouseover",
      "mouseout",
      "mouseenter",
      "mouseleave",
      "pointerover",
      "pointerout",
      "pointerenter",
      "pointerleave",
      "mousemove",
      "pointermove"
    ].forEach(function (type) {
      document.addEventListener(
        type,
        function (e) {
          findNav();
          if (navRoot && e.target instanceof Node && navRoot.contains(e.target)) {
            e.stopPropagation();
          }
        },
        true
      );
    });
  }

  let activeVideo = null;
  let dragging = false;
  let hovering = false;
  // ---- Settings ----------------------------------------------------------
  // Persisted as one JSON blob; the popup reads/writes through the
  // __reelSeekerGetSettings/__reelSeekerSetSettings hooks below.
  const SETTINGS_KEY = "rsSettings";
  const DEFAULT_SETTINGS = {
    autoNext: false,
    downloads: true,
    speed: 1,
    skip: 10,
    // Volume level (0–1) re-applied to every video; wantSound remembers
    // whether the user last had sound on, so it can be restored after a
    // page load (once the user has interacted — browsers block it before).
    volume: 1,
    rememberVolume: true,
    wantSound: false,
    // Press-and-hold on the video plays at 2× until released.
    holdSpeed: true
  };
  const settings = Object.assign({}, DEFAULT_SETTINGS);
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    // Migrate the old standalone auto-next flag.
    if (saved.autoNext == null && localStorage.getItem("rsAutoNext") != null) {
      saved.autoNext = localStorage.getItem("rsAutoNext") === "1";
    }
    Object.assign(settings, saved);
  } catch (e) {}
  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (e) {}
  }

  let autoNext = !!settings.autoNext;
  let lastAutoAdvance = 0;
  let autoNextSuppressUntil = 0; // set on manual seeks so they don't look like a loop-wrap

  // ---- Shadow host ----------------------------------------------------

  const hostEl = document.createElement("div");
  hostEl.id = "reel-seeker-host";
  hostEl.style.cssText = "all:initial;position:fixed;z-index:2147483647;";
  const shadow = hostEl.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = `
    :host, * { box-sizing: border-box; }
    #bar {
      position: fixed; display: none; align-items: center; gap: 4px;
      height: ${BAR_H}px; padding: 0 12px;
      background: linear-gradient(to top, rgba(0,0,0,.78), rgba(0,0,0,.35) 70%, rgba(0,0,0,0));
      border-bottom-left-radius: 4px; border-bottom-right-radius: 4px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #fff; user-select: none; -webkit-user-select: none;
      pointer-events: none;
    }
    #bar.show { display: flex; }
    .btn, .track { pointer-events: auto; }

    .btn {
      background: none; border: none; color: #fff; cursor: pointer;
      display: flex; align-items: center; justify-content: center;
      padding: 4px; border-radius: 6px; flex-shrink: 0; opacity: .95;
    }
    .btn:hover { background: rgba(255,255,255,.18); opacity: 1; }
    .btn:focus { outline: none; }
    .btn svg { width: 20px; height: 20px; display: block; fill: #fff; }
    .btn.small svg { width: 18px; height: 18px; }
    .btn.on svg { fill: #ff2d6f; }

    .time { font-size: 12px; font-variant-numeric: tabular-nums;
      flex-shrink: 0; text-shadow: 0 1px 2px rgba(0,0,0,.6); min-width: 34px; }
    .time.dur { text-align: right; }

    .track {
      position: relative; flex: 1; height: 16px; cursor: pointer;
      display: flex; align-items: center;
    }
    .rail {
      position: absolute; left: 0; right: 0; height: 4px; border-radius: 4px;
      background: rgba(255,255,255,.32);
    }
    .buffered {
      position: absolute; left: 0; height: 4px; border-radius: 4px;
      background: rgba(255,255,255,.45); width: 0;
    }
    .fill {
      position: absolute; left: 0; height: 4px; border-radius: 4px;
      background: #ff2d6f; width: 0;
    }
    .thumb {
      position: absolute; width: 13px; height: 13px; border-radius: 50%;
      background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.5);
      transform: translateX(-50%); left: 0; opacity: 0;
      transition: opacity .12s ease;
    }
    .track:hover .thumb, #bar.dragging .thumb { opacity: 1; }
    .track:hover .rail, .track:hover .buffered, .track:hover .fill { height: 6px; }

    /* Narrow video: the track gets its own full-width row at the very
       bottom, the controls sit above it (current / duration side by side). */
    #bar.compact {
      flex-wrap: wrap; align-content: flex-end;
      height: ${BAR_H + TRACK_ROW_H}px;
    }
    #bar.compact .track { order: 1; flex: 0 0 100%; height: ${TRACK_ROW_H}px; }
    #bar.compact .time { min-width: 0; }
    #bar.compact .time.dur { text-align: left; margin-right: auto; opacity: .8; }
    #bar.compact .time.dur::before { content: "/ "; }

    .speed {
      font-size: 12px; font-weight: 700; min-width: 40px; text-align: center;
      padding: 4px 6px;
    }

    /* Floating download buttons — one over the active video, one over the
       main post image. */
    .dlbtn {
      position: fixed; display: none; align-items: center; justify-content: center;
      width: 36px; height: 36px; padding: 0; border: none; border-radius: 50%;
      background: rgba(0,0,0,.6); cursor: pointer;
    }
    .dlbtn:hover { background: rgba(0,0,0,.85); }
    .dlbtn svg { width: 20px; height: 20px; fill: #fff; }
    .dlbtn.loading { cursor: default; }
    .dlbtn.loading svg { display: none; }
    .dlbtn.loading::after {
      content: ""; width: 16px; height: 16px; border-radius: 50%;
      border: 2px solid rgba(255,255,255,.35); border-top-color: #fff;
      animation: rs-spin .7s linear infinite;
    }
    @keyframes rs-spin { to { transform: rotate(360deg); } }

    /* Narrowest videos: drop the least-used pieces so nothing overflows. */
    #bar.tiny .time.dur { display: none; }
    #bar.tiny .time.cur { margin-right: auto; }

    /* Pop-ups above a bar button: volume slider (hover) and speed menu
       (click). The wrapper keeps the hover alive across the gap. */
    .pop-wrap { position: relative; display: flex; flex-shrink: 0; pointer-events: auto; }
    .pop {
      position: absolute; bottom: 100%; left: 50%; transform: translateX(-50%);
      display: none; padding-bottom: 6px; pointer-events: auto;
    }
    .pop-wrap.open .pop, .vol-wrap:hover .pop, .vol-wrap.dragging .pop { display: block; }
    .pop-inner {
      background: rgba(20,20,20,.94); border-radius: 8px;
      box-shadow: 0 4px 16px rgba(0,0,0,.5);
    }
    .volbox {
      width: 32px; height: 104px; padding: 12px 0; display: flex;
      justify-content: center; cursor: pointer; touch-action: none;
    }
    .volrail {
      position: relative; width: 4px; height: 100%; border-radius: 4px;
      background: rgba(255,255,255,.3);
    }
    .volfill {
      position: absolute; left: 0; right: 0; bottom: 0; height: 100%;
      border-radius: 4px; background: #ff2d6f;
    }
    .volthumb {
      position: absolute; left: 50%; bottom: 100%; width: 12px; height: 12px;
      border-radius: 50%; background: #fff; transform: translate(-50%, 50%);
      box-shadow: 0 1px 4px rgba(0,0,0,.5);
    }
    .speedmenu {
      padding: 4px; display: grid; grid-template-columns: 1fr 1fr; gap: 2px;
      width: 112px;
    }
    .speedmenu button {
      all: unset; box-sizing: border-box; font-family: inherit; font-size: 12px;
      font-weight: 600; color: #fff; padding: 6px 0; text-align: center;
      border-radius: 6px; cursor: pointer;
    }
    .speedmenu button:hover { background: rgba(255,255,255,.16); }
    .speedmenu button.cur { background: #ff2d6f; }

    /* Floating UI outside the bar: hold-to-2× badge, progress toast, the
       profile "Bulk download" pill and its selection toolbar. All bottom
       centre — Instagram keeps its Messages button bottom-right. */
    .ui {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #fff; user-select: none; -webkit-user-select: none;
    }
    .badge {
      position: fixed; display: none; transform: translateX(-50%);
      padding: 6px 12px; border-radius: 999px; background: rgba(0,0,0,.65);
      font-size: 13px; font-weight: 700; pointer-events: none;
    }
    .badge.show { display: block; }
    .toast {
      position: fixed; left: 50%; bottom: 84px; transform: translateX(-50%); display: none;
      align-items: center; gap: 10px; max-width: 340px; padding: 10px 14px;
      border-radius: 10px; background: rgba(20,20,20,.95);
      box-shadow: 0 6px 24px rgba(0,0,0,.45); font-size: 13px; line-height: 1.35;
    }
    .toast.show { display: flex; }
    .toast button, .bulkbar button, .pill {
      all: unset; box-sizing: border-box; cursor: pointer; font-family: inherit;
      font-size: 12px; font-weight: 700; color: #fff; padding: 6px 10px;
      border-radius: 8px; background: rgba(255,255,255,.14); white-space: nowrap;
    }
    .toast button:hover, .bulkbar button:hover { background: rgba(255,255,255,.26); }
    .pill {
      position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%); display: none;
      align-items: center; gap: 6px; padding: 10px 14px; border-radius: 999px;
      background: #ff2d6f; box-shadow: 0 4px 16px rgba(0,0,0,.35); font-size: 13px;
    }
    .pill:hover { background: #ff4d84; }
    .pill.show { display: flex; }
    .pill svg { width: 16px; height: 16px; fill: #fff; }
    .bulkbar {
      position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%);
      display: none; align-items: center; justify-content: center; gap: 8px;
      flex-wrap: wrap; max-width: calc(100vw - 24px); padding: 10px 12px;
      border-radius: 12px; background: rgba(20,20,20,.96);
      box-shadow: 0 6px 24px rgba(0,0,0,.5); font-size: 13px;
    }
    .bulkbar.show { display: flex; }
    .bulkbar .primary { background: #ff2d6f; }
    .bulkbar .primary:hover { background: #ff4d84; }
    .bulkbar select {
      background: rgba(255,255,255,.1); color: #fff;
      border: 1px solid rgba(255,255,255,.25); border-radius: 6px;
      font-family: inherit; font-size: 12px; font-weight: 600; padding: 4px;
    }
    .bulkbar select option { background: #222; color: #fff; }
    .bulkbar .sep { width: 1px; height: 20px; background: rgba(255,255,255,.2); }
    .bulkbar .count { font-weight: 700; min-width: 80px; text-align: center; }

    /* Ticks over selected grid tiles. Drawn here, over the page, rather than
       inside Instagram's tiles — touching their DOM shifts the like/comment
       hover overlay. */
    .marks { position: fixed; inset: 0; overflow: hidden; pointer-events: none; }
    .mark {
      position: fixed; display: none; pointer-events: none;
      border: 4px solid #ff2d6f; background: rgba(255,45,111,.2);
    }
    .mark::after {
      content: "✓"; position: absolute; top: 8px; left: 8px; width: 26px;
      height: 26px; border-radius: 50%; background: #ff2d6f; color: #fff;
      font: 700 16px/26px sans-serif; text-align: center;
    }
  `;
  shadow.appendChild(style);

  // ---- Icons ----------------------------------------------------------

  const IC = {
    play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>',
    back: function (n) {
      return (
        '<svg viewBox="0 0 24 24"><path d="M12 5V1L7 6l5 5V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z"/>' +
        '<text x="12" y="15.5" font-size="7" font-weight="700" text-anchor="middle" fill="#fff" font-family="sans-serif">' +
        n +
        "</text></svg>"
      );
    },
    fwd: function (n) {
      return (
        '<svg viewBox="0 0 24 24"><path d="M12 5V1l5 5-5 5V7a5 5 0 1 0 5 5h2a7 7 0 1 1-7-7z"/>' +
        '<text x="12" y="15.5" font-size="7" font-weight="700" text-anchor="middle" fill="#fff" font-family="sans-serif">' +
        n +
        "</text></svg>"
      );
    },
    autoNext:
      '<svg viewBox="0 0 24 24"><path d="M6 18l8.5-6L6 6v12zM16 6h2v12h-2z"/></svg>',
    download:
      '<svg viewBox="0 0 24 24"><path d="M5 20h14v-2H5v2zM19 9h-4V3H9v6H5l7 7 7-7z"/></svg>',
    // Stack with a down arrow — "download all" (carousel / stories zip).
    downloadAll:
      '<svg viewBox="0 0 24 24"><path fill-rule="evenodd" d="M4 6H2v14a2 2 0 0 0 2 2h14v-2H4V6zm16-4H8a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zm-1 8-5 5-5-5h3V5h4v5h3z"/></svg>',
    vol:
      '<svg viewBox="0 0 24 24"><path d="M3 10v4h4l5 5V5L7 10H3zm13.5 2a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg>',
    mute:
      '<svg viewBox="0 0 24 24"><path d="M16.5 12a4.5 4.5 0 0 0-2.5-4v2.2l2.4 2.4c.1-.2.1-.4.1-.6zM19 12c0 .9-.2 1.8-.5 2.6l1.5 1.5A9 9 0 0 0 14 3.2v2.1c2.9.9 5 3.5 5 6.7zM4.3 3 3 4.3 7.7 9H3v6h4l5 5v-6.7l4.2 4.2c-.7.5-1.4.9-2.2 1.2v2.1a9 9 0 0 0 3.7-1.8l2 2 1.3-1.3L4.3 3zM12 4 9.9 6.1 12 8.2V4z"/></svg>'
  };

  // ---- Build bar ------------------------------------------------------

  const bar = document.createElement("div");
  bar.id = "bar";

  const backBtn = mkBtn("small", IC.back(settings.skip), "Back (,)");
  const playBtn = mkBtn("", IC.play, "Play/Pause (k)");
  const fwdBtn = mkBtn("small", IC.fwd(settings.skip), "Forward (.)");
  const curTime = mkSpan("time cur", "0:00");
  const track = document.createElement("div");
  track.className = "track";
  const rail = mkDiv("rail");
  const buffered = mkDiv("buffered");
  const fill = mkDiv("fill");
  const thumb = mkDiv("thumb");
  track.append(rail, buffered, fill, thumb);
  const durTime = mkSpan("time dur", "0:00");
  // Volume: button toggles sound, hovering reveals a vertical slider.
  const volWrap = mkDiv("pop-wrap vol-wrap");
  const volBtn = mkBtn("small", IC.vol, "Sound (m) — scroll or Shift+↑/↓ for volume");
  const volPop = mkDiv("pop");
  const volBox = mkDiv("pop-inner volbox");
  const volRail = mkDiv("volrail");
  const volFill = mkDiv("volfill");
  const volThumb = mkDiv("volthumb");
  volRail.append(volFill, volThumb);
  volBox.appendChild(volRail);
  volPop.appendChild(volBox);
  volWrap.append(volBtn, volPop);

  // Speed: button opens a menu of rates.
  const speedWrap = mkDiv("pop-wrap speed-wrap");
  const speedBtn = mkBtn("speed", null, "Playback speed (< / >)");
  speedBtn.textContent = "1×";
  const speedPop = mkDiv("pop");
  const speedMenu = mkDiv("pop-inner speedmenu");
  const speedItems = SPEEDS.map(function (sp) {
    const b = document.createElement("button");
    b.textContent = sp + "×";
    b.__speed = sp;
    speedMenu.appendChild(b);
    return b;
  });
  speedPop.appendChild(speedMenu);
  speedWrap.append(speedBtn, speedPop);

  const autoNextBtn = mkBtn("small", IC.autoNext, "Auto-next reel (a)");

  bar.append(
    backBtn,
    playBtn,
    fwdBtn,
    curTime,
    track,
    durTime,
    volWrap,
    speedWrap,
    autoNextBtn
  );
  shadow.appendChild(bar);


  function mkDlBtn(title) {
    const b = document.createElement("button");
    b.className = "dlbtn";
    b.innerHTML = IC.download;
    b.title = title;
    shadow.appendChild(b);
    return b;
  }
  const imgDl = mkDlBtn("Download video (d)");
  const postDl = mkDlBtn("Download image");
  const storyDl = mkDlBtn("Download this story (d)");
  // "Download all" — every slide of a carousel post as one zip — pinned
  // under the single-download button.
  const zipDl = mkDlBtn("Download all as zip (Shift+D)");
  zipDl.innerHTML = IC.downloadAll;

  // Hold-to-2× badge.
  const holdBadge = mkDiv("ui badge");
  holdBadge.textContent = HOLD_SPEED + "× ▶▶";

  // Progress toast for zip / bulk jobs.
  const toastEl = mkDiv("ui toast");
  const toastText = mkSpan("", "");
  const toastCancel = document.createElement("button");
  toastCancel.textContent = "Cancel";
  toastEl.append(toastText, toastCancel);

  // Profile pages: "Bulk download" pill → selection toolbar.
  const bulkPill = document.createElement("button");
  bulkPill.className = "ui pill";
  bulkPill.innerHTML = IC.downloadAll + "<span>Bulk download</span>";
  const bulkBar = mkDiv("ui bulkbar");
  const bulkCount = mkSpan("count", "0 selected");
  const bulkSelAll = document.createElement("button");
  bulkSelAll.textContent = "Select all loaded";
  const bulkDlSel = document.createElement("button");
  bulkDlSel.className = "primary";
  bulkDlSel.textContent = "Download selected";
  const bulkLatestN = document.createElement("select");
  [25, 50, 100, 200].forEach(function (n) {
    const o = document.createElement("option");
    o.value = String(n);
    o.textContent = "Latest " + n;
    if (n === 50) o.selected = true;
    bulkLatestN.appendChild(o);
  });
  const bulkDlLatest = document.createElement("button");
  bulkDlLatest.textContent = "Download latest";
  const bulkClose = document.createElement("button");
  bulkClose.textContent = "✕";
  bulkClose.title = "Exit bulk download";
  bulkBar.append(
    bulkCount,
    bulkSelAll,
    bulkDlSel,
    mkDiv("sep"),
    bulkLatestN,
    bulkDlLatest,
    bulkClose
  );
  const marksEl = mkDiv("marks");
  shadow.append(marksEl, holdBadge, toastEl, bulkPill, bulkBar);

  function mount() {
    (document.body || document.documentElement).appendChild(hostEl);
  }
  if (document.body) mount();
  else document.addEventListener("DOMContentLoaded", mount);

  function mkBtn(cls, svg, title) {
    const b = document.createElement("button");
    b.className = "btn" + (cls ? " " + cls : "");
    if (svg) b.innerHTML = svg;
    if (title) b.title = title;
    return b;
  }
  function mkDiv(cls) {
    const d = document.createElement("div");
    d.className = cls;
    return d;
  }
  function mkSpan(cls, txt) {
    const s = document.createElement("span");
    s.className = cls;
    s.textContent = txt;
    return s;
  }

  // ---- Helpers --------------------------------------------------------

  function fmt(t) {
    if (!isFinite(t) || t < 0) t = 0;
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    return m + ":" + (s < 10 ? "0" : "") + s;
  }

  // Ancestors that clip their content (overflow hidden/clip/scroll/auto).
  // Carousel posts keep every slide's <video> in the DOM, just translated
  // sideways inside an overflow-hidden list — so a raw rect looks on-screen
  // even when the slide is not the one showing. Cached per video and
  // refreshed every 2s (the ancestor chain rarely changes).
  function getClippers(v) {
    const now = performance.now();
    if (v.__rsClipsAt && now - v.__rsClipsAt < 2000) return v.__rsClips;
    v.__rsClipsAt = now;
    const clips = [];
    let el = v.parentElement;
    while (el && el !== document.body) {
      const cs = getComputedStyle(el);
      if (/hidden|clip|scroll|auto/.test(cs.overflow + cs.overflowX + cs.overflowY)) {
        clips.push(el);
      }
      el = el.parentElement;
    }
    v.__rsClips = clips;
    return clips;
  }

  // The video's rect intersected with all clipping ancestors; null when the
  // video is fully clipped away (e.g. an inactive carousel slide).
  function visibleRect(v, r) {
    let left = r.left;
    let top = r.top;
    let right = r.right;
    let bottom = r.bottom;
    const clips = getClippers(v);
    for (let i = 0; i < clips.length; i++) {
      const cr = clips[i].getBoundingClientRect();
      if (cr.left > left) left = cr.left;
      if (cr.top > top) top = cr.top;
      if (cr.right < right) right = cr.right;
      if (cr.bottom < bottom) bottom = cr.bottom;
      if (right - left < 1 || bottom - top < 1) return null;
    }
    return { left: left, top: top, right: right, bottom: bottom };
  }

  // Opening a post from explore / a profile grid shows it in a modal while
  // the grid — autoplaying previews included — stays mounted underneath.
  // Hit-test the video's visible center: if a dialog that doesn't contain
  // this video sits on top, the video is covered and must not get the bar.
  function coveredByDialog(v, c) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cx = (Math.max(c.left, 0) + Math.min(c.right, vw)) / 2;
    const cy = (Math.max(c.top, 0) + Math.min(c.bottom, vh)) / 2;
    const hit = document.elementFromPoint(cx, cy);
    if (!hit || hit === hostEl) return false; // our overlay isn't cover
    if (hit === v) return false;
    const dlg = hit.closest('[role="dialog"]');
    if (dlg && !dlg.contains(v)) return true;
    // Not every cover is a dialog — the reel viewer opened from explore is a
    // plain full-page layer. Instagram's own player overlays share a wrapper
    // about the size of the video; a foreign layer only meets the video much
    // higher up, in an ancestor far larger than it.
    let anc = v.parentElement;
    while (anc && !anc.contains(hit)) anc = anc.parentElement;
    if (!anc) return true;
    const ar = anc.getBoundingClientRect();
    const r = v.getBoundingClientRect();
    return ar.width * ar.height > 3 * r.width * r.height;
  }

  function pickActiveVideo() {
    const vids = document.querySelectorAll("video");
    let best = null;
    let bestScore = -1;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    vids.forEach(function (v) {
      const r = v.getBoundingClientRect();
      if (r.width < 120 || r.height < 120) return; // ignore tiny/thumbnails
      const c = visibleRect(v, r);
      if (!c) return; // clipped away — inactive carousel slide
      const visW = Math.max(0, Math.min(c.right, vw) - Math.max(c.left, 0));
      const visH = Math.max(0, Math.min(c.bottom, vh) - Math.max(c.top, 0));
      let score = visW * visH;
      if (score <= 0) return;
      if (coveredByDialog(v, c)) return; // explore grid behind a post modal
      if (!v.paused && !v.ended) score *= 3; // strongly prefer the one playing
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    });
    return best;
  }

  // The main post image on screen — same visibility rules as videos, but
  // only inside an <article> (feed/post), which keeps profile grids and
  // avatars out.
  function pickActiveImage() {
    const imgs = document.querySelectorAll("article img");
    let best = null;
    let bestScore = -1;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    imgs.forEach(function (im) {
      const r = im.getBoundingClientRect();
      if (r.width < 240 || r.height < 240) return;
      if (/profile picture/i.test(im.getAttribute("alt") || "")) return;
      const c = visibleRect(im, r);
      if (!c) return;
      const visW = Math.max(0, Math.min(c.right, vw) - Math.max(c.left, 0));
      const visH = Math.max(0, Math.min(c.bottom, vh) - Math.max(c.top, 0));
      const score = visW * visH;
      if (score <= 0 || score <= bestScore) return;
      // SPA leftovers: the previous page can stay mounted, laid out, and
      // merely covered by the new view. Hit-test the image's visible center —
      // if what's on top there isn't this post, the image isn't really shown.
      const cx = (Math.max(c.left, 0) + Math.min(c.right, vw)) / 2;
      const cy = (Math.max(c.top, 0) + Math.min(c.bottom, vh)) / 2;
      const hit = document.elementFromPoint(cx, cy);
      if (!hit) return;
      const art = im.closest("article");
      const related =
        hit === im ||
        im.contains(hit) ||
        (art && art.contains(hit)) ||
        hit === hostEl; // our own overlay doesn't count as cover
      if (!related) return;
      bestScore = score;
      best = im;
    });
    return best;
  }

  // ---- Download ---------------------------------------------------------

  function onStories() {
    return /^\/stories\//.test(location.pathname);
  }

  // Explore (/explore, /explore/tags/…, /explore/locations/…) is a grid of
  // autoplaying previews — no seek bar there. Opening a tile navigates to
  // /p/… or /reel/…, where the bar comes back.
  function onExplore() {
    return /^\/explore(\/|$)/.test(location.pathname);
  }

  // The media object in IG's React props carries direct CDN URLs —
  // video_versions for videos (the <video> src is often an undownloadable
  // blob: URL), image_versions2 for photos. IG mixes two shapes: snake_case
  // (private API) and camelCase / GraphQL fields — accept all of them.
  function isMediaObj(obj) {
    return !!(
      obj.video_versions ||
      obj.videoVersions ||
      obj.image_versions2 ||
      obj.imageVersions2 ||
      obj.video_url ||
      obj.display_url
    );
  }

  function videoUrlFrom(m) {
    if (!m) return null;
    const vv = m.video_versions || m.videoVersions;
    if (vv && vv.length) return vv[0].url; // first entry = highest quality
    if (typeof m.video_url === "string") return m.video_url;
    return null;
  }

  function imageUrlFrom(m) {
    if (!m) return null;
    const iv = m.image_versions2 || m.imageVersions2;
    if (iv && iv.candidates && iv.candidates.length) return iv.candidates[0].url;
    if (typeof m.display_url === "string") return m.display_url;
    return null;
  }

  function mediaFromObj(obj, depth) {
    if (!obj || typeof obj !== "object") return null;
    if (isMediaObj(obj)) return obj;
    if (depth <= 0) return null;
    for (const k in obj) {
      if (k === "children") continue;
      const val = obj[k];
      if (!val || typeof val !== "object") continue;
      if (Array.isArray(val)) {
        for (let i = 0; i < val.length && i < 3; i++) {
          const r = mediaFromObj(val[i], depth - 1);
          if (r) return r;
        }
      } else {
        const r = mediaFromObj(val, depth - 1);
        if (r) return r;
      }
    }
    return null;
  }

  function reactMedia(el) {
    let fiber = null;
    for (const k in el) {
      if (k.indexOf("__reactFiber$") === 0) {
        fiber = el[k];
        break;
      }
    }
    for (let d = 0; fiber && d < 60; d++, fiber = fiber.return) {
      const m = mediaFromObj(fiber.memoizedProps, 3);
      if (m) return m;
    }
    return null;
  }

  // Instagram's video player component carries the progressive (plain MP4)
  // URLs of the exact video it is playing — the element itself streams via
  // MSE and only has a blob: src. Unlike the generic prop walk above this can
  // never return a neighbouring item.
  function playerSrc(el) {
    let fiber = null;
    for (const k in el) {
      if (k.indexOf("__reactFiber$") === 0) {
        fiber = el[k];
        break;
      }
    }
    for (let d = 0; fiber && d < 30; d++, fiber = fiber.return) {
      const impl = fiber.memoizedProps && fiber.memoizedProps.implementations;
      if (!Array.isArray(impl)) continue;
      for (let i = 0; i < impl.length; i++) {
        const data = impl[i] && impl[i].data;
        const url = data && (data.hdSrc || data.sdSrc);
        if (typeof url === "string" && /^https?:/.test(url)) return url;
      }
    }
    return null;
  }

  function igFilename(m, ext) {
    const code = m && (m.code || m.pk || m.id);
    return "instagram-" + (code || Date.now()) + "." + ext;
  }

  // A post's shortcode is the media id (pk) encoded in IG's base64 alphabet.
  // Extended share codes append extra data — the pk is the first 11 chars.
  function shortcodeToPk(code) {
    code = code.slice(0, 11);
    const chars =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let n = 0n;
    for (let i = 0; i < code.length; i++) {
      const idx = chars.indexOf(code[i]);
      if (idx < 0) return null;
      n = n * 64n + BigInt(idx);
    }
    return n.toString();
  }

  // Shortcode for the media element: a permalink inside its <article> (feed),
  // else the page URL (/p/…, /reel/…, /reels/… all carry it).
  function shortcodeFor(el) {
    const art = el.closest ? el.closest("article") : null;
    if (art) {
      const a = art.querySelector("a[href*='/p/'], a[href*='/reel/']");
      const m =
        a && a.getAttribute("href").match(/\/(?:p|reels?)\/([A-Za-z0-9_-]+)/);
      if (m) return m[1];
    }
    const m2 = location.pathname.match(/\/(?:p|reels?)\/([A-Za-z0-9_-]+)/);
    return m2 ? m2[1] : null;
  }

  // IG's own media-info API — same-origin, session-authenticated. This is
  // the fallback when React props don't expose the media (desktop reels
  // stream via MSE, so video.src is an unusable blob: URL).
  function fetchMediaInfo(pk) {
    return fetch("https://www.instagram.com/api/v1/media/" + pk + "/info/", {
      credentials: "include",
      headers: { "x-ig-app-id": "936619743392459" }
    })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(function (j) {
        return (j && j.items && j.items[0]) || null;
      });
  }

  function apiMediaForEl(el, wantVideo) {
    const code = shortcodeFor(el);
    const pk = code && shortcodeToPk(code);
    if (!pk) return Promise.resolve(null);
    return fetchMediaInfo(pk)
      .then(function (item) {
        if (!item) return null;
        let m = item;
        if (item.carousel_media && item.carousel_media.length) {
          m = null;
          for (let i = 0; i < item.carousel_media.length; i++) {
            const cm = item.carousel_media[i];
            if (wantVideo ? videoUrlFrom(cm) : imageUrlFrom(cm)) {
              m = cm;
              break;
            }
          }
          if (!m) m = item.carousel_media[0];
        }
        const url = wantVideo ? videoUrlFrom(m) : imageUrlFrom(m);
        return url
          ? { url: url, name: igFilename(item, wantVideo ? "mp4" : "jpg") }
          : null;
      })
      .catch(function () {
        return null;
      });
  }

  // Fetch → blob → <a download>. A plain <a download> would be ignored
  // cross-origin; the CDN sends CORS headers, so fetching works. If it
  // doesn't, open the raw URL so the user can save it manually.
  function downloadUrl(url, name) {
    return fetch(url, { credentials: "omit", mode: "cors" })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.blob();
      })
      .then(function (b) {
        const u = URL.createObjectURL(b);
        const a = document.createElement("a");
        a.href = u;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () {
          URL.revokeObjectURL(u);
        }, 4000);
      })
      .catch(function () {
        window.open(url, "_blank");
      });
  }

  function downloadActiveVideo() {
    const v = activeVideo;
    if (!v) return Promise.resolve();
    const m = reactMedia(v);
    let url = videoUrlFrom(m);
    const src = v.currentSrc || v.src || "";
    if (!url && /^https?:/.test(src)) url = src;
    if (!url) url = playerSrc(v);
    if (url) {
      const code = shortcodeFor(v);
      return downloadUrl(url, igFilename(m || (code ? { code: code } : null), "mp4"));
    }
    return apiMediaForEl(v, true).then(function (res) {
      if (res) return downloadUrl(res.url, res.name);
      console.warn("[Reel Seeker] no downloadable video URL found");
    });
  }

  // Largest srcset candidate — currentSrc may be a smaller responsive pick.
  function bestImageUrl(im) {
    let url = im.currentSrc || im.src;
    if (im.srcset) {
      let bestW = 0;
      im.srcset.split(",").forEach(function (part) {
        const bits = part.trim().split(/\s+/);
        const w = parseInt(bits[1], 10) || 0;
        if (w > bestW) {
          bestW = w;
          url = bits[0];
        }
      });
    }
    return url;
  }

  function downloadImage(im) {
    const m = reactMedia(im);
    let url = imageUrlFrom(m);
    if (!url) url = bestImageUrl(im);
    if (url) return downloadUrl(url, igFilename(m, "jpg"));
    return apiMediaForEl(im, false).then(function (res) {
      if (res) return downloadUrl(res.url, res.name);
      console.warn("[Reel Seeker] no downloadable image URL found");
    });
  }

  // Busy state: the clicked button becomes a spinner until the download
  // (fetch + save) settles; further downloads are ignored meanwhile.
  let dlBusy = false;
  function runDownload(btn, thunk) {
    if (dlBusy || !settings.downloads) return;
    dlBusy = true;
    btn.classList.add("loading");
    const done = function () {
      dlBusy = false;
      btn.classList.remove("loading");
    };
    Promise.resolve()
      .then(thunk)
      .then(done, done);
  }
  function triggerDownload() {
    if (onStories()) {
      if (storyDl.__el) runDownload(storyDl, downloadStory);
    } else if (activeVideo) {
      runDownload(imgDl, downloadActiveVideo);
    } else if (postDl.__img) {
      runDownload(postDl, function () {
        return downloadImage(postDl.__img);
      });
    }
  }

  // Image downloads only make sense on feed / post pages. On reel
  // and story pages any qualifying <img> is a leftover from the previous SPA
  // page (IG keeps it mounted) or a poster — pinning a button to it puts a
  // stray icon over the reel.
  function imagesAllowed() {
    return !/^\/(reels?(\/|$)|stories\/)/.test(location.pathname);
  }

  function pinDlBtn(btn, el, dy) {
    if (!el) {
      btn.style.display = "none";
      return;
    }
    const r = el.getBoundingClientRect();
    btn.style.display = "flex";
    btn.style.left = Math.min(r.right, window.innerWidth) - 44 + "px";
    btn.style.top = Math.max(r.top, 0) + (dy || 8) + "px";
  }

  // ---- Stories ----------------------------------------------------------
  // The story on screen: the large video or image straddling the viewport's
  // horizontal center (neighbouring stories sit off to the sides). Cached
  // briefly — this runs every frame and scans every <img>.
  let storyPickAt = 0;
  let storyPick = null;
  function pickStoryMedia() {
    const now = performance.now();
    if (now - storyPickAt < 200 && (!storyPick || storyPick.isConnected)) {
      return storyPick;
    }
    storyPickAt = now;
    const vh = window.innerHeight;
    const cx = window.innerWidth / 2;
    let best = null;
    let bestA = 0;
    document.querySelectorAll("video, img").forEach(function (el) {
      const r = el.getBoundingClientRect();
      if (r.width < 200 || r.height < 300) return;
      if (r.left > cx || r.right < cx || r.bottom < 0 || r.top > vh) return;
      const isVideo = el.tagName === "VIDEO";
      if (!isVideo && /profile picture/i.test(el.getAttribute("alt") || "")) return;
      let a = r.width * r.height;
      if (isVideo) a *= 2; // a video story also renders a poster image
      if (a > bestA) {
        bestA = a;
        best = el;
      }
    });
    storyPick = best;
    return best;
  }

  function extFromUrl(url, fallback) {
    const m = /\.(jpe?g|png|webp|heic|mp4|mov)(?:[?#]|$)/i.exec(
      String(url).split("?")[0] + "?"
    );
    return m ? m[1].toLowerCase().replace("jpeg", "jpg") : fallback;
  }

  // /stories/<user>/<pk>/ → { user, pk }; /stories/highlights/<id>/ → { highlight }.
  function storyRef() {
    const h = location.pathname.match(/^\/stories\/highlights\/(\d+)/);
    if (h) return { highlight: h[1] };
    const m = location.pathname.match(/^\/stories\/([^/]+)(?:\/(\d+))?/);
    return m ? { user: m[1], pk: m[2] || null } : null;
  }

  // The story being shown. Sources tied to this exact element come first —
  // its own https src, then the player component's MP4 URL — because React
  // props near a story hold the whole reel, so the generic prop walk can
  // return a neighbouring item. The media-info API (by the pk in the URL)
  // is the fallback.
  function downloadStory() {
    const el = storyDl.__el;
    if (!el) return Promise.resolve();
    const ref = storyRef() || {};
    const isVideo = el.tagName === "VIDEO";
    const base =
      "instagram-story-" +
      (ref.user || (ref.highlight ? "highlight-" + ref.highlight : "")) +
      "-" +
      (ref.pk || Date.now());
    const fallbackExt = isVideo ? "mp4" : "jpg";
    let url = null;
    if (isVideo) {
      const src = el.currentSrc || el.src || "";
      url = /^https?:/.test(src) ? src : playerSrc(el);
    } else {
      url = bestImageUrl(el);
    }
    if (url) return downloadUrl(url, base + "." + extFromUrl(url, fallbackExt));
    const viaApi = ref.pk
      ? fetchMediaInfo(ref.pk).catch(function () {
          return null;
        })
      : Promise.resolve(null);
    return viaApi.then(function (item) {
      const m = item || reactMedia(el);
      const u = isVideo ? videoUrlFrom(m) : imageUrlFrom(m);
      if (u) return downloadUrl(u, base + "." + extFromUrl(u, fallbackExt));
      toast("Couldn't find this story's file.", { ms: 4000 });
    });
  }

  // ---- Carousel detection -----------------------------------------------
  // A carousel post renders its slides as <li>s in a <ul>, with Next / Go
  // back arrows laid over the media. (The post modal has its own Next /
  // Back arrows too, but those sit outside the media's box.)
  function isCarousel(el) {
    const now = performance.now();
    if (el.__rsCarAt && now - el.__rsCarAt < 600) return el.__rsCar;
    el.__rsCarAt = now;
    let found = !!(el.closest("li") && el.closest("ul"));
    if (!found) {
      const r = el.getBoundingClientRect();
      let root = el.parentElement;
      for (let i = 0; i < 10 && root && !found; i++, root = root.parentElement) {
        const btns = root.querySelectorAll(
          'button[aria-label="Next"], button[aria-label="Go back"]'
        );
        for (let k = 0; k < btns.length; k++) {
          const br = btns[k].getBoundingClientRect();
          const bx = br.left + br.width / 2;
          const by = br.top + br.height / 2;
          if (bx > r.left && bx < r.right && by > r.top && by < r.bottom) {
            found = true;
            break;
          }
        }
        if (btns.length) break;
      }
    }
    el.__rsCar = found;
    return found;
  }

  // Floating buttons at the top-right of the active media: one on the
  // playing video, one on the main post image — both can show at once in
  // the feed — plus "download all" under them on carousels. Stories get
  // their own button, placed below Instagram's story header controls.
  // Nothing at all on explore.
  function updateImgDl(v) {
    if (!settings.downloads || onExplore()) {
      pinDlBtn(imgDl, null);
      pinDlBtn(postDl, null);
      pinDlBtn(storyDl, null);
      pinDlBtn(zipDl, null);
      postDl.__img = null;
      storyDl.__el = null;
      zipDl.__el = null;
      return;
    }
    if (onStories()) {
      const el = pickStoryMedia();
      pinDlBtn(imgDl, null);
      pinDlBtn(postDl, null);
      postDl.__img = null;
      storyDl.__el = el;
      zipDl.__el = null;
      pinDlBtn(storyDl, el, 64);
      pinDlBtn(zipDl, null);
      return;
    }
    storyDl.__el = null;
    pinDlBtn(storyDl, null);
    pinDlBtn(imgDl, v);
    const im = imagesAllowed() ? pickActiveImage() : null;
    postDl.__img = im;
    pinDlBtn(postDl, im);
    let car = null;
    if (v && isCarousel(v)) car = v;
    else if (im && isCarousel(im)) car = im;
    zipDl.__el = car;
    pinDlBtn(zipDl, car, 52);
  }

  function positionBar(v) {
    const r = v.getBoundingClientRect();
    const vw = window.innerWidth;
    let width = Math.min(r.width, vw);
    let left = Math.max(0, r.left);
    if (left + width > vw) width = vw - left;
    bar.style.left = left + "px";
    bar.style.width = width + "px";
    const compact = width < COMPACT_W;
    bar.classList.toggle("compact", compact);
    bar.classList.toggle("tiny", width < 400);
    bar.style.top = r.bottom - BAR_H - (compact ? TRACK_ROW_H : 0) + "px";
  }

  // ---- UI update loop -------------------------------------------------

  function updateUI(v) {
    const dur = v.duration;
    const cur = v.currentTime;
    const hasDur = isFinite(dur) && dur > 0;

    if (!dragging) {
      const pct = hasDur ? (cur / dur) * 100 : 0;
      fill.style.width = pct + "%";
      thumb.style.left = pct + "%";
    }
    // buffered
    try {
      if (v.buffered && v.buffered.length && hasDur) {
        const end = v.buffered.end(v.buffered.length - 1);
        buffered.style.width = Math.min(100, (end / dur) * 100) + "%";
      }
    } catch (e) {
      /* ignore */
    }

    const curStr = fmt(cur);
    if (curTime.textContent !== curStr) curTime.textContent = curStr;
    const durStr = hasDur ? fmt(dur) : "–:–";
    if (durTime.textContent !== durStr) durTime.textContent = durStr;

    // IMPORTANT: only rewrite button contents when the state actually changes.
    // Rewriting innerHTML every frame would delete the node mid-click and
    // swallow the click event.
    const playState = v.paused ? "play" : "pause";
    if (playBtn.__state !== playState) {
      playBtn.__state = playState;
      playBtn.innerHTML = v.paused ? IC.play : IC.pause;
    }
    const sp = v.playbackRate || 1;
    const spStr = sp + "×";
    if (speedBtn.textContent !== spStr) speedBtn.textContent = spStr;
    renderVolume(v);
  }

  function loop() {
    requestAnimationFrame(loop);
    // Above the early return below — the URL still changes on pages with no
    // video (profiles, explore), and the panel's address bar should follow.
    reportUrl();
    checkLayout();
    // Same: the nav rail must stay collapsed on video-less pages too.
    keepNavCollapsed();
    updateBulkUI();
    const v = pickActiveVideo();
    updateImgDl(v);
    checkReelLayout(v);
    if (!v || onExplore()) {
      hide();
      return;
    }
    // Scrolled to a different reel — drop the previous one's intent so it can
    // autoplay/behave normally if revisited.
    if (activeVideo && activeVideo !== v) {
      activeVideo.__rsWantPaused = undefined;
      activeVideo.__rsWantMuted = undefined;
    }
    activeVideo = v;
    ensureHooks(v);
    // Default playback speed — applied once per video so the speed button
    // still works normally afterwards.
    if (!v.__rsSpeedApplied) {
      v.__rsSpeedApplied = true;
      if (settings.speed !== 1) v.playbackRate = settings.speed;
    }
    syncVolume(v);
    hideIgAudio();
    restoreSound(v);
    enforceHold(v);
    bar.classList.add("show");
    positionBar(v);
    updateUI(v);
    maybeAutoNext(v);
  }

  function hide() {
    if (!dragging) {
      bar.classList.remove("show");
      speedWrap.classList.remove("open");
      activeVideo = null;
    }
  }

  requestAnimationFrame(loop);

  // ---- Controls -------------------------------------------------------

  // Instagram re-applies its own paused/muted state from React, fighting our
  // direct changes. We record the user's intent on the element and re-enforce
  // it whenever Instagram flips it back.
  function ensureHooks(v) {
    if (v.__rsHooked) return;
    v.__rsHooked = true;
    v.addEventListener("play", function () {
      if (v.__rsWantPaused === true) {
        // IG resumed against the user's wish — pause again next tick.
        setTimeout(function () {
          if (v.__rsWantPaused === true) v.pause();
        }, 0);
      }
    });
    v.addEventListener("volumechange", function () {
      if (v.__rsWantMuted != null && v.muted !== v.__rsWantMuted) {
        v.muted = v.__rsWantMuted;
      }
    });
  }

  function togglePlay() {
    if (!activeVideo) return;
    const v = activeVideo;
    ensureHooks(v);
    if (v.paused) {
      v.__rsWantPaused = false;
      const p = v.play();
      if (p && p.catch) p.catch(function () {});
    } else {
      v.__rsWantPaused = true;
      v.pause();
    }
    updateUI(v);
  }
  function skip(sec) {
    if (!activeVideo || !isFinite(activeVideo.duration)) return;
    autoNextSuppressUntil = performance.now() + 800;
    activeVideo.currentTime = Math.max(
      0,
      Math.min(activeVideo.duration, activeVideo.currentTime + sec)
    );
  }
  // Speed chosen from the menu or the < / > keys is remembered as the
  // default for the following videos.
  function setSpeed(rate) {
    applySettings({ speed: rate });
    if (activeVideo) updateUI(activeVideo);
  }
  function stepSpeed(dir) {
    if (!activeVideo) return;
    const cur = activeVideo.playbackRate || 1;
    let idx = 0;
    let bestD = Infinity;
    SPEEDS.forEach(function (sp, i) {
      const d = Math.abs(sp - cur);
      if (d < bestD) {
        bestD = d;
        idx = i;
      }
    });
    idx = Math.max(0, Math.min(SPEEDS.length - 1, idx + dir));
    setSpeed(SPEEDS[idx]);
  }
  function renderSpeedMenu() {
    const cur = activeVideo ? activeVideo.playbackRate || 1 : settings.speed;
    speedItems.forEach(function (b) {
      b.classList.toggle("cur", b.__speed === cur);
    });
  }

  function toggleMute() {
    if (!activeVideo) return;
    const v = activeVideo;
    ensureHooks(v);
    if (v.muted || v.volume === 0) {
      v.__rsWantMuted = false;
      v.muted = false;
      if (v.volume === 0) v.volume = 1;
    } else {
      v.__rsWantMuted = true;
      v.muted = true;
    }
    updateUI(v);
  }

  // Instagram's own audio toggle — the small speaker button IG renders on the
  // video. Clicking it (instead of muting the <video> directly) flips IG's
  // global sound state, so the next reels follow it too. Our volume button
  // replaces it on screen: the IG button is hidden but kept in the page, so
  // it can still be clicked from code.
  function findIgAudioButton() {
    if (!activeVideo) return null;
    let root = activeVideo.parentElement;
    for (let i = 0; i < 8 && root; i++) {
      const svg = root.querySelector('svg[aria-label*="udio"]');
      if (svg) {
        const btn = svg.closest('button, [role="button"]');
        if (btn) return btn;
      }
      root = root.parentElement;
    }
    return null;
  }
  // Hide an Instagram overlay control together with its round backdrop: the
  // dark circle is a wrapper around the button, the same size as it. Hidden,
  // not removed — the audio button must stay clickable from code.
  function hideWithBackdrop(btn) {
    let el = btn;
    const r = btn.getBoundingClientRect();
    for (let i = 0; i < 3 && el.parentElement; i++) {
      const pr = el.parentElement.getBoundingClientRect();
      if (pr.width > r.width * 1.5 || pr.height > r.height * 1.5) break;
      el = el.parentElement;
    }
    if (el.style.visibility !== "hidden") {
      el.style.visibility = "hidden";
      el.style.pointerEvents = "none";
    }
  }
  // The "Tags" (tagged people) button Instagram lays over the bottom-left
  // corner of feed videos — right where our bar's first button sits.
  function findIgTagsButton() {
    const v = activeVideo;
    if (!v) return null;
    const vr = v.getBoundingClientRect();
    let root = v.parentElement;
    for (let i = 0; i < 8 && root; i++) {
      const svg = root.querySelector('svg[aria-label="Tags"]');
      if (svg) {
        const r = svg.getBoundingClientRect();
        const inside =
          r.left >= vr.left && r.right <= vr.right && r.top >= vr.top && r.bottom <= vr.bottom;
        return inside ? svg.closest('button, [role="button"]') : null;
      }
      root = root.parentElement;
    }
    return null;
  }
  let igChromeAt = 0;
  function hideIgAudio() {
    const now = performance.now();
    if (now - igChromeAt < 250) return;
    igChromeAt = now;
    const audio = findIgAudioButton();
    if (audio) hideWithBackdrop(audio);
    const tags = findIgTagsButton();
    if (tags) hideWithBackdrop(tags);
  }
  function toggleIgAudio(noRecord) {
    if (activeVideo) activeVideo.__rsWantMuted = undefined;
    const btn = findIgAudioButton();
    if (btn) btn.click();
    else toggleMute();
    if (!noRecord) recordSoundSoon();
  }

  // ---- Volume -------------------------------------------------------------
  // Instagram only ever mutes/unmutes — it never touches video.volume — so
  // the level is ours: stored in settings and re-applied to every video.
  let volDragging = false;

  function syncVolume(v) {
    if (volDragging) return;
    if (!settings.rememberVolume && !v.__rsVolSet) return;
    if (Math.abs(v.volume - settings.volume) > 0.005) v.volume = settings.volume;
  }

  function renderVolume(v) {
    const muted = v.muted || v.volume === 0;
    const st = muted ? "mute" : "vol";
    if (volBtn.__state !== st) {
      volBtn.__state = st;
      volBtn.innerHTML = IC[st];
    }
    const pct = Math.round(v.volume * 100) + "%";
    if (volFill.__pct !== pct) {
      volFill.__pct = pct;
      volFill.style.height = pct;
      volThumb.style.bottom = pct;
    }
  }

  // fromUser: called inside a user gesture, so unmuting is allowed.
  function setVolume(x, fromUser) {
    x = Math.max(0, Math.min(1, x));
    const raised = x > settings.volume;
    settings.volume = x;
    saveSettings();
    const v = activeVideo;
    if (!v) return;
    v.__rsVolSet = true;
    v.volume = x;
    // Turning the level up while muted means "I want to hear it".
    if (fromUser && raised && v.muted) toggleIgAudio();
    renderVolume(v);
  }

  // Remember whether sound was last on. Read back a moment after a toggle,
  // once Instagram has applied it.
  function recordSoundSoon() {
    setTimeout(function () {
      if (!activeVideo) return;
      const on = !activeVideo.muted;
      if (settings.wantSound !== on) {
        settings.wantSound = on;
        saveSettings();
      }
    }, 300);
  }

  // After a page load Instagram starts muted (browsers refuse unmuted
  // autoplay). If the user last had sound on, turn it back on right after
  // their first interaction with the page — the earliest moment allowed.
  let soundGesture = false;
  let soundRestored = false;
  function restoreSound(v) {
    if (soundRestored || !soundGesture) return;
    soundRestored = true;
    if (!settings.wantSound || !settings.rememberVolume) return;
    setTimeout(function () {
      if (activeVideo === v && v.muted) toggleIgAudio(true);
    }, 350);
  }

  function volFromPointer(e) {
    const r = volRail.getBoundingClientRect();
    setVolume(1 - (e.clientY - r.top) / r.height, true);
  }

  // ---- Hold to 2× ---------------------------------------------------------
  // Press and hold on the video: after a short delay it plays at 2× until
  // release. The click that follows the release is swallowed so Instagram
  // doesn't treat the hold as a pause/play tap.
  let hold = null;
  let swallowClickUntil = 0;

  function endHold() {
    if (!hold) return;
    clearTimeout(hold.timer);
    if (hold.active) {
      hold.v.playbackRate = hold.prevRate;
      holdBadge.classList.remove("show");
      swallowClickUntil = performance.now() + 350;
    }
    hold = null;
  }
  function enforceHold(v) {
    if (!hold || !hold.active) return;
    if (hold.v !== v) {
      endHold();
      return;
    }
    // Instagram pauses on press; keep playing while the hold lasts.
    if (v.paused) {
      const p = v.play();
      if (p && p.catch) p.catch(function () {});
    }
    if (v.playbackRate !== HOLD_SPEED) v.playbackRate = HOLD_SPEED;
    const r = v.getBoundingClientRect();
    holdBadge.style.left = r.left + r.width / 2 + "px";
    holdBadge.style.top = Math.max(r.top, 0) + 16 + "px";
  }
  document.addEventListener(
    "pointerdown",
    function (e) {
      if (e.isTrusted) soundGesture = true;
      if (!settings.holdSpeed || e.button !== 0 || !e.isTrusted) return;
      if (onStories() || bulkMode) return;
      const v = activeVideo;
      if (!v || e.target === hostEl || !(e.target instanceof Element)) return;
      const r = v.getBoundingClientRect();
      if (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      )
        return;
      // Small controls laid over the video (like, mute, links) keep their
      // normal behaviour; only the video surface itself triggers the hold.
      const ctl = e.target.closest('a, button, [role="button"], input, textarea');
      if (ctl) {
        const cr = ctl.getBoundingClientRect();
        if (cr.width * cr.height < 0.25 * r.width * r.height) return;
      }
      endHold();
      const h = {
        v: v,
        x: e.clientX,
        y: e.clientY,
        active: false,
        prevRate: v.playbackRate || 1,
        timer: 0
      };
      h.timer = setTimeout(function () {
        if (hold !== h) return;
        h.active = true;
        holdBadge.classList.add("show");
        enforceHold(v);
      }, HOLD_DELAY_MS);
      hold = h;
    },
    true
  );
  document.addEventListener(
    "pointermove",
    function (e) {
      if (!hold || hold.active) return;
      if (Math.abs(e.clientX - hold.x) + Math.abs(e.clientY - hold.y) > 10) endHold();
    },
    true
  );
  ["pointerup", "pointercancel", "dragstart"].forEach(function (type) {
    document.addEventListener(type, endHold, true);
  });
  window.addEventListener("blur", endHold);
  document.addEventListener(
    "keydown",
    function (e) {
      if (e.isTrusted) soundGesture = true;
    },
    true
  );
  document.addEventListener(
    "click",
    function (e) {
      if (performance.now() < swallowClickUntil && e.target !== hostEl) {
        swallowClickUntil = 0;
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      // A click on Instagram's own audio button changes the sound state too.
      if (e.isTrusted && e.target instanceof Element && activeVideo) {
        const b = findIgAudioButton();
        if (b && b.contains(e.target)) recordSoundSoon();
      }
    },
    true
  );

  // ---- Zip (store-only) ----------------------------------------------------
  // Photos and videos are already compressed, so files are stored as-is —
  // which keeps this to headers and a CRC, no compression library needed.
  const CRC_TABLE = (function () {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  // files: [{ name, data: Uint8Array }] → Blob
  function makeZip(files) {
    const enc = new TextEncoder();
    const d = new Date();
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosDate =
      ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const parts = [];
    const central = [];
    let offset = 0;
    let centralSize = 0;
    files.forEach(function (f) {
      const name = enc.encode(f.name);
      const crc = crc32(f.data);
      const size = f.data.length;
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true);
      lh.setUint16(4, 20, true); // version needed
      lh.setUint16(6, 0x0800, true); // UTF-8 names
      lh.setUint16(8, 0, true); // method: stored
      lh.setUint16(10, dosTime, true);
      lh.setUint16(12, dosDate, true);
      lh.setUint32(14, crc, true);
      lh.setUint32(18, size, true);
      lh.setUint32(22, size, true);
      lh.setUint16(26, name.length, true);
      parts.push(lh.buffer, name, f.data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true);
      ch.setUint16(4, 20, true);
      ch.setUint16(6, 20, true);
      ch.setUint16(8, 0x0800, true);
      ch.setUint16(10, 0, true);
      ch.setUint16(12, dosTime, true);
      ch.setUint16(14, dosDate, true);
      ch.setUint32(16, crc, true);
      ch.setUint32(20, size, true);
      ch.setUint32(24, size, true);
      ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);
      central.push(ch.buffer, name);
      centralSize += 46 + name.length;
      offset += 30 + name.length + size;
    });
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    return new Blob(parts.concat(central, [end.buffer]), { type: "application/zip" });
  }
  // Test hook (also handy from the console).
  window.__reelSeekerMakeZip = makeZip;

  function saveBlob(blob, name) {
    const u = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = u;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () {
      URL.revokeObjectURL(u);
    }, 60000);
  }

  // ---- Toast ----------------------------------------------------------------
  let toastTimer = 0;
  // opts.cancel: show a Cancel button wired to it; opts.ms: auto-hide.
  function toast(msg, opts) {
    opts = opts || {};
    toastText.textContent = msg;
    toastCancel.style.display = opts.cancel ? "" : "none";
    toastCancel.__fn = opts.cancel || null;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    if (opts.ms) {
      toastTimer = setTimeout(function () {
        toastEl.classList.remove("show");
      }, opts.ms);
    }
  }
  toastCancel.addEventListener("click", function () {
    if (toastCancel.__fn) toastCancel.__fn();
  });

  // ---- Instagram API (throttled) ------------------------------------------
  // Same-origin, session-authenticated calls — the ones Instagram's own web
  // app makes. Bulk jobs issue many in a row, so they are spaced out (with
  // jitter) and every job is capped, to stay well clear of rate limits.
  const API_GAP_MS = 1500;
  const MAX_BULK_POSTS = 200;
  const ZIP_SPLIT_BYTES = 350 * 1024 * 1024;
  let lastApiAt = 0;

  function sleep(ms) {
    return new Promise(function (res) {
      setTimeout(res, ms);
    });
  }
  async function igApi(path) {
    const wait = lastApiAt + API_GAP_MS + Math.random() * 500 - Date.now();
    if (wait > 0) await sleep(wait);
    lastApiAt = Date.now();
    const r = await fetch(location.origin + path, {
      credentials: "include",
      headers: { "x-ig-app-id": "936619743392459" }
    });
    if (!r.ok) {
      const err = new Error("HTTP " + r.status);
      err.status = r.status;
      throw err;
    }
    return r.json();
  }
  function isBlocked(e) {
    return !!e && (e.status === 401 || e.status === 403 || e.status === 429);
  }
  function apiErrMsg(e) {
    return isBlocked(e)
      ? "Instagram refused the request (rate limit, private account or not logged in). Try again later."
      : "Couldn't reach Instagram — check your connection and try again.";
  }
  async function fetchItem(pk) {
    const j = await igApi("/api/v1/media/" + pk + "/info/");
    return (j && j.items && j.items[0]) || null;
  }
  // Every file of a post: all carousel slides, or the single photo or
  // video. → [{ url, name }]
  function entriesFor(item) {
    const user = (item.user && item.user.username) || "instagram";
    const base = user + "_" + (item.code || item.pk || item.id);
    const slides =
      item.carousel_media && item.carousel_media.length ? item.carousel_media : [item];
    const out = [];
    slides.forEach(function (m, i) {
      const vid = videoUrlFrom(m);
      const url = vid || imageUrlFrom(m);
      if (!url) return;
      out.push({
        url: url,
        name:
          base +
          (slides.length > 1 ? "_" + (i + 1) : "") +
          "." +
          extFromUrl(url, vid ? "mp4" : "jpg")
      });
    });
    return out;
  }

  // ---- Jobs: collect → download → zip -----------------------------------
  // One at a time. The toast shows progress and carries the Cancel button;
  // cancelling keeps (and saves) whatever was fetched so far.
  let job = null;

  async function downloadEntries(entries, zipBase, j, say) {
    if (entries.length === 1) {
      say("Downloading…");
      await downloadUrl(entries[0].url, entries[0].name);
      return { saved: 1, failed: 0 };
    }
    const used = {};
    let files = [];
    let bytes = 0;
    let part = 1;
    let saved = 0;
    let failed = 0;
    const flush = function (final) {
      if (!files.length) return;
      const suffix = part > 1 || !final ? "-part" + part : "";
      saveBlob(makeZip(files), zipBase + suffix + ".zip");
      part++;
      files = [];
      bytes = 0;
    };
    for (let i = 0; i < entries.length; i++) {
      if (j.cancel) break;
      say("Downloading " + (i + 1) + " / " + entries.length + "…");
      try {
        const r = await fetch(entries[i].url, { credentials: "omit", mode: "cors" });
        if (!r.ok) throw new Error("HTTP " + r.status);
        const data = new Uint8Array(await r.arrayBuffer());
        let name = entries[i].name;
        for (let n = 2; used[name]; n++) name = entries[i].name.replace(/(\.\w+)$/, "-" + n + "$1");
        used[name] = true;
        files.push({ name: name, data: data });
        bytes += data.length;
        saved++;
        if (bytes > ZIP_SPLIT_BYTES) flush(false);
      } catch (e) {
        failed++;
      }
      await sleep(120);
    }
    flush(true);
    return { saved: saved, failed: failed };
  }

  // collect(job, say) → { entries, note? }
  async function runJob(collect, zipBase) {
    if (job) {
      return;
    }
    const j = { cancel: false };
    job = j;
    const say = function (m) {
      toast(m, {
        cancel: function () {
          j.cancel = true;
          toast("Cancelling…");
        }
      });
    };
    let msg;
    try {
      let res;
      try {
        res = await collect(j, say);
      } catch (e) {
        res = { entries: [], note: apiErrMsg(e) };
      }
      const entries = (res && res.entries) || [];
      if (!entries.length) {
        msg = (res && res.note) || (j.cancel ? "Cancelled." : "Nothing to download.");
      } else {
        const out = await downloadEntries(entries, zipBase, j, say);
        msg =
          (j.cancel ? "Cancelled — saved " : "Saved ") +
          out.saved +
          (out.saved === 1 ? " file" : " files") +
          (out.failed ? ", " + out.failed + " failed" : "") +
          "." +
          (res.note ? " " + res.note : "");
      }
    } catch (e) {
      msg = "Download failed.";
    }
    job = null;
    toast(msg, { ms: 6000 });
  }

  // Every slide of a post.
  function collectPost(code) {
    return async function (j, say) {
      say("Fetching post…");
      const pk = shortcodeToPk(code);
      const item = pk && (await fetchItem(pk));
      return { entries: item ? entriesFor(item) : [] };
    };
  }

  // Chosen posts, one media-info call each.
  function collectCodes(codes) {
    return async function (j, say) {
      let entries = [];
      let note = "";
      for (let i = 0; i < codes.length && !j.cancel; i++) {
        say("Fetching post " + (i + 1) + " / " + codes.length + "…");
        try {
          const pk = shortcodeToPk(codes[i]);
          const item = pk && (await fetchItem(pk));
          if (item) entries = entries.concat(entriesFor(item));
        } catch (e) {
          if (isBlocked(e)) {
            note = apiErrMsg(e);
            break;
          }
        }
      }
      return { entries: entries, note: note };
    };
  }

  // The newest n posts of the profile grid on screen. Instagram's web app no
  // longer exposes a paged feed endpoint, so the grid itself is the list:
  // scroll it the way a person would until n tiles have gone by (the grid
  // loads 12 at a time and recycles rows, hence collecting as we go), then
  // fetch those posts like a manual selection.
  function collectLatest(n) {
    return async function (j, say) {
      const codes = [];
      const seen = {};
      const grab = function () {
        gridLinks().forEach(function (a) {
          const c = codeOfLink(a);
          if (c && !seen[c] && codes.length < n) {
            seen[c] = true;
            codes.push(c);
          }
        });
      };
      const startY = window.scrollY;
      grab();
      let idle = 0;
      while (codes.length < n && idle < 5 && !j.cancel) {
        say("Finding posts " + codes.length + " / " + n + "…");
        const before = codes.length;
        window.scrollTo(0, document.documentElement.scrollHeight);
        await sleep(1100);
        grab();
        idle = codes.length === before ? idle + 1 : 0;
      }
      window.scrollTo(0, startY);
      if (j.cancel || !codes.length) return { entries: [] };
      return collectCodes(codes)(j, say);
    };
  }

  // The zip button (and Shift+D): every slide of the post on screen.
  function downloadAllHere() {
    if (!settings.downloads || onStories()) return;
    if (job) {
      toast("A download is already running.", { ms: 2500 });
      return;
    }
    const el = zipDl.__el || activeVideo || postDl.__img;
    const code = el && shortcodeFor(el);
    if (!code) return;
    runJob(collectPost(code), "instagram-" + code);
  }

  // ---- Bulk download (profile pages) ------------------------------------
  // A pill on profile grids opens selection mode: clicking a tile ticks it
  // instead of opening the post. "Download selected" zips the ticked posts;
  // "Download latest" takes the newest N without any ticking.
  const RESERVED_PATHS =
    /^(explore|reels?|p|tv|stories|direct|accounts|about|legal|developer|web|challenge|emails|press|api|your_activity|notifications|oauth|graphql|ar|privacy|terms|session|login|signup)$/i;
  let bulkMode = false;
  let bulkUser = null;
  const bulkSel = new Set();
  let bulkAt = 0;

  function profileUser() {
    const m = location.pathname.match(
      /^\/([A-Za-z0-9._]{1,30})\/?(?:(?:reels|tagged)\/?)?$/
    );
    if (!m || RESERVED_PATHS.test(m[1])) return null;
    return m[1];
  }
  function gridLinks() {
    return document.querySelectorAll(
      'main a[href*="/p/"], main a[href*="/reel/"]'
    );
  }
  function codeOfLink(a) {
    const m = (a.getAttribute("href") || "").match(/\/(?:p|reel)\/([A-Za-z0-9_-]+)/);
    return m ? m[1] : null;
  }
  // Ticked tiles get a frame and a check, drawn in our own overlay at the
  // tile's on-screen position — every frame, so they follow scrolling and
  // Instagram's row recycling. Instagram's tiles themselves are untouched.
  const markPool = [];
  function paintTiles(clear) {
    let n = 0;
    if (!clear && bulkSel.size) {
      const vh = window.innerHeight;
      gridLinks().forEach(function (a) {
        if (!bulkSel.has(codeOfLink(a))) return;
        const r = a.getBoundingClientRect();
        if (r.width < 20 || r.bottom < 0 || r.top > vh) return;
        let m = markPool[n];
        if (!m) {
          m = mkDiv("mark");
          markPool[n] = m;
          marksEl.appendChild(m);
        }
        m.style.display = "block";
        m.style.left = r.left + "px";
        m.style.top = r.top + "px";
        m.style.width = r.width + "px";
        m.style.height = r.height + "px";
        n++;
      });
    }
    for (let i = n; i < markPool.length; i++) markPool[i].style.display = "none";
  }
  function renderBulkCount() {
    bulkCount.textContent = bulkSel.size + " selected";
    bulkDlSel.style.opacity = bulkSel.size ? "" : ".45";
  }
  function setBulkMode(on) {
    bulkMode = on;
    if (!on) {
      bulkSel.clear();
      paintTiles(true);
    }
    bulkUser = on ? profileUser() : null;
    renderBulkCount();
    bulkBar.classList.toggle("show", on);
  }
  // Runs every frame from the loop; the DOM work is throttled.
  function updateBulkUI() {
    if (bulkMode) paintTiles(false);
    const now = performance.now();
    if (now - bulkAt < 300) return;
    bulkAt = now;
    const user = settings.downloads ? profileUser() : null;
    if (bulkMode && user !== bulkUser) setBulkMode(false);
    const showPill = !!user && !bulkMode && gridLinks().length > 0;
    bulkPill.classList.toggle("show", showPill);
  }

  bulkPill.addEventListener("click", function () {
    setBulkMode(true);
    bulkPill.classList.remove("show");
  });
  bulkClose.addEventListener("click", function () {
    setBulkMode(false);
  });
  bulkSelAll.addEventListener("click", function () {
    gridLinks().forEach(function (a) {
      const c = codeOfLink(a);
      if (c && bulkSel.size < MAX_BULK_POSTS) bulkSel.add(c);
    });
    renderBulkCount();
    paintTiles(false);
  });
  bulkDlSel.addEventListener("click", function () {
    if (!bulkSel.size) {
      toast("Click posts in the grid to select them first.", { ms: 3500 });
      return;
    }
    if (job) {
      toast("A download is already running.", { ms: 2500 });
      return;
    }
    const codes = Array.from(bulkSel);
    runJob(collectCodes(codes), "instagram-" + (bulkUser || "posts") + "-" + codes.length);
  });
  bulkDlLatest.addEventListener("click", function () {
    if (!bulkUser) return;
    if (job) {
      toast("A download is already running.", { ms: 2500 });
      return;
    }
    const n = Math.min(MAX_BULK_POSTS, parseInt(bulkLatestN.value, 10) || 50);
    runJob(collectLatest(n), "instagram-" + bulkUser + "-latest-" + n);
  });
  // Selection mode: a click on a grid tile ticks it instead of opening it.
  document.addEventListener(
    "click",
    function (e) {
      if (!bulkMode || e.target === hostEl || !(e.target instanceof Element)) return;
      const a = e.target.closest("a[href]");
      const code = a && a.closest("main") && codeOfLink(a);
      if (!code) return;
      e.preventDefault();
      e.stopPropagation();
      if (bulkSel.has(code)) bulkSel.delete(code);
      else if (bulkSel.size < MAX_BULK_POSTS) bulkSel.add(code);
      else toast("Up to " + MAX_BULK_POSTS + " posts per download.", { ms: 3000 });
      renderBulkCount();
      paintTiles(false);
    },
    true
  );

  // ---- Auto-next --------------------------------------------------------

  function renderAutoNext() {
    autoNextBtn.classList.toggle("on", autoNext);
    autoNextBtn.title = "Auto-next reel (a) — " + (autoNext ? "on" : "off");
  }
  renderAutoNext();

  function setAutoNext(on) {
    applySettings({ autoNext: !!on });
  }

  // ---- Apply settings ----------------------------------------------------

  function refreshSkipUI() {
    backBtn.innerHTML = IC.back(settings.skip);
    fwdBtn.innerHTML = IC.fwd(settings.skip);
    backBtn.title = "Back " + settings.skip + "s (,)";
    fwdBtn.title = "Forward " + settings.skip + "s (.)";
  }

  function applySettings(patch) {
    Object.assign(settings, patch || {});
    settings.speed = parseFloat(settings.speed) || 1;
    settings.skip = parseInt(settings.skip, 10) || 10;
    const vol = parseFloat(settings.volume);
    settings.volume = isFinite(vol) ? Math.max(0, Math.min(1, vol)) : 1;
    settings.rememberVolume = settings.rememberVolume !== false;
    settings.holdSpeed = settings.holdSpeed !== false;
    settings.wantSound = !!settings.wantSound;
    autoNext = !!settings.autoNext;
    // A speed change applies to the video on screen straight away.
    if (patch && patch.speed != null && activeVideo) {
      activeVideo.playbackRate = settings.speed;
    }
    saveSettings();
    renderAutoNext();
    refreshSkipUI();
  }
  applySettings({});

  // Exposed for the extension popup — we run in the page's MAIN world, so
  // the popup reaches these via chrome.scripting.executeScript({world:"MAIN"}).
  window.__reelSeekerGetSettings = function () {
    return Object.assign({}, settings);
  };
  window.__reelSeekerSetSettings = applySettings;

  function clickNextReel() {
    const el =
      document.querySelector('div[aria-label="Navigate to next reel"]') ||
      document.querySelector('[aria-label*="next reel" i][role="button"]');
    if (el) el.click();
  }

  // Reels loop, so "ended" rarely fires — also detect the time snapping from
  // the end back to the start.
  function maybeAutoNext(v) {
    const prev = v.__rsPrevT;
    v.__rsPrevT = v.currentTime;
    if (!autoNext || dragging) return;
    const dur = v.duration;
    if (!isFinite(dur) || dur <= 1) return;
    const cur = v.currentTime;
    const now = performance.now();
    if (now < autoNextSuppressUntil) return;
    const ended = v.ended || (!v.paused && cur >= dur - 0.05);
    const wrapped =
      !v.paused && prev != null && prev > dur - 0.35 && cur < 0.5;
    if (!ended && !wrapped) return;
    if (now - lastAutoAdvance < 1500) return; // one advance per reel
    lastAutoAdvance = now;
    clickNextReel();
  }

  playBtn.addEventListener("click", togglePlay);
  backBtn.addEventListener("click", function () {
    skip(-settings.skip);
  });
  fwdBtn.addEventListener("click", function () {
    skip(settings.skip);
  });
  speedBtn.addEventListener("click", function () {
    renderSpeedMenu();
    speedWrap.classList.toggle("open");
  });
  speedItems.forEach(function (b) {
    b.addEventListener("click", function () {
      setSpeed(b.__speed);
      speedWrap.classList.remove("open");
    });
  });
  // Any press outside the speed control closes its menu.
  bar.addEventListener("pointerdown", function (e) {
    if (!speedWrap.contains(e.target)) speedWrap.classList.remove("open");
  });
  document.addEventListener(
    "pointerdown",
    function (e) {
      if (e.target !== hostEl) speedWrap.classList.remove("open");
    },
    true
  );

  volBtn.addEventListener("click", function () {
    const v = activeVideo;
    if (!v) return;
    // Level at zero: "unmute" has to raise it, or nothing would be heard.
    if (v.volume === 0) setVolume(0.5, true);
    else toggleIgAudio();
  });
  volWrap.addEventListener(
    "wheel",
    function (e) {
      e.preventDefault();
      e.stopPropagation();
      setVolume(settings.volume + (e.deltaY < 0 ? 0.05 : -0.05), true);
    },
    { passive: false }
  );
  volBox.addEventListener("pointerdown", function (e) {
    volDragging = true;
    volWrap.classList.add("dragging");
    volBox.setPointerCapture(e.pointerId);
    volFromPointer(e);
    e.preventDefault();
  });
  volBox.addEventListener("pointermove", function (e) {
    if (volDragging) volFromPointer(e);
  });
  ["pointerup", "pointercancel"].forEach(function (type) {
    volBox.addEventListener(type, function (e) {
      if (!volDragging) return;
      volDragging = false;
      volWrap.classList.remove("dragging");
      try {
        volBox.releasePointerCapture(e.pointerId);
      } catch (err) {}
    });
  });


  autoNextBtn.addEventListener("click", function () {
    setAutoNext(!autoNext);
  });
  imgDl.addEventListener("click", function (e) {
    // Keep the click off Instagram — it would open/like the post.
    e.stopPropagation();
    e.preventDefault();
    if (activeVideo) runDownload(imgDl, downloadActiveVideo);
  });
  postDl.addEventListener("click", function (e) {
    e.stopPropagation();
    e.preventDefault();
    if (postDl.__img) {
      runDownload(postDl, function () {
        return downloadImage(postDl.__img);
      });
    }
  });
  storyDl.addEventListener("click", function (e) {
    e.stopPropagation();
    e.preventDefault();
    runDownload(storyDl, downloadStory);
  });
  zipDl.addEventListener("click", function (e) {
    e.stopPropagation();
    e.preventDefault();
    downloadAllHere();
  });
  [imgDl, postDl, storyDl, zipDl, toastEl, bulkPill, bulkBar].forEach(function (el) {
    ["pointerdown", "mousedown", "dblclick"].forEach(function (type) {
      el.addEventListener(type, function (e) {
        e.stopPropagation();
      });
    });
  });
  [toastEl, bulkPill, bulkBar].forEach(function (el) {
    el.addEventListener("click", function (e) {
      e.stopPropagation();
    });
  });

  // Seek: click + drag on the track
  function seekToClientX(clientX) {
    if (!activeVideo || !isFinite(activeVideo.duration)) return;
    autoNextSuppressUntil = performance.now() + 800;
    const r = track.getBoundingClientRect();
    let ratio = (clientX - r.left) / r.width;
    ratio = Math.max(0, Math.min(1, ratio));
    fill.style.width = ratio * 100 + "%";
    thumb.style.left = ratio * 100 + "%";
    activeVideo.currentTime = ratio * activeVideo.duration;
  }

  track.addEventListener("pointerdown", function (e) {
    if (!activeVideo) return;
    dragging = true;
    bar.classList.add("dragging");
    track.setPointerCapture(e.pointerId);
    seekToClientX(e.clientX);
    e.preventDefault();
    e.stopPropagation();
  });
  track.addEventListener("pointermove", function (e) {
    if (dragging) seekToClientX(e.clientX);
  });
  track.addEventListener("pointerup", function (e) {
    if (!dragging) return;
    dragging = false;
    bar.classList.remove("dragging");
    try {
      track.releasePointerCapture(e.pointerId);
    } catch (err) {}
  });

  // Stop the bar's own clicks from bubbling to Instagram (which would
  // pause/like/navigate the reel).
  bar.addEventListener("click", function (e) {
    e.stopPropagation();
  });
  bar.addEventListener("pointerdown", function (e) {
    e.stopPropagation();
  });
  bar.addEventListener("dblclick", function (e) {
    e.stopPropagation();
  });

  // Keyboard: , / . skip, k play/pause — only with an active video, not
  // while typing. Arrow keys are left to Instagram (prev/next navigation).
  document.addEventListener(
    "keydown",
    function (e) {
      const t = e.target;
      const typing =
        t &&
        (t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.isContentEditable);
      if (typing) return;
      // No video on screen: only the download keys do anything (an image
      // post, or an image story).
      if (!activeVideo && !/^d$/i.test(e.key)) return;

      // Leave browser / OS shortcuts (Ctrl+F, Cmd+D, Alt+…) alone.
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      let handled = true;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (e.key === ",") skip(-settings.skip);
      else if (e.key === ".") skip(settings.skip);
      else if (e.key === "<") stepSpeed(-1);
      else if (e.key === ">") stepSpeed(1);
      else if (e.shiftKey && e.key === "ArrowUp") setVolume(settings.volume + 0.1, true);
      else if (e.shiftKey && e.key === "ArrowDown") setVolume(settings.volume - 0.1, true);
      else if (key === "k") togglePlay();
      else if (key === "m") toggleIgAudio();
      else if (key === "a") setAutoNext(!autoNext);
      else if (key === "d" && e.shiftKey) downloadAllHere();
      else if (key === "d") triggerDownload();
      else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );
})();
