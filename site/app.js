// Plain vanilla JS for Agent Zoo downloads: detects the visitor's OS and resolves the latest GitHub release assets.
(function () {
  var REPO = "HasnainMSyed/Agent-Zoo";
  var API_URL = "https://api.github.com/repos/" + REPO + "/releases/latest";
  var FALLBACK_URL = "https://github.com/" + REPO + "/releases/latest";

  // Theme toggle (no tracking or cookies).
  var themeBtn = document.getElementById("theme-toggle");
  var root = document.documentElement;
  function currentDark() {
    var attr = root.getAttribute("data-theme");
    if (attr === "dark") return true;
    if (attr === "light") return false;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  function syncThemeLabel() {
    if (themeBtn) themeBtn.textContent = currentDark() ? "Light" : "Dark";
  }
  if (themeBtn) {
    syncThemeLabel();
    themeBtn.addEventListener("click", function () {
      root.setAttribute("data-theme", currentDark() ? "light" : "dark");
      syncThemeLabel();
    });
  }

  // Detect the visitor's operating system.
  function detectPlatform() {
    var uaData = navigator.userAgentData && navigator.userAgentData.platform ? String(navigator.userAgentData.platform) : "";
    var plat = (uaData || navigator.platform || "").toLowerCase();
    var ua = (navigator.userAgent || "").toLowerCase();
    if (/android|iphone|ipad|ipod|mobile/.test(ua)) return null;
    if (plat.indexOf("win") >= 0 || ua.indexOf("windows") >= 0) return "win";
    if (plat.indexOf("mac") >= 0 || ua.indexOf("mac os x") >= 0) return "mac";
    if (plat.indexOf("linux") >= 0 || ua.indexOf("linux") >= 0) {
      if (/ubuntu|debian|mint|pop/.test(ua)) return "deb";
      return "deb";
    }
    return null;
  }

  var osHint = document.getElementById("os-hint");
  var detected = detectPlatform();
  var LABELS = {
    deb: "Linux detected. Download the .deb package for Ubuntu and Debian, or AppImage for any distro.",
    appimage: "Linux detected. Download the AppImage or .deb package below.",
    win: "Windows detected. Your installer is highlighted below.",
    mac: "macOS detected. The Apple Silicon disk image is highlighted below."
  };
  if (detected) {
    var card = document.querySelector('.dl-card[data-platform="' + detected + '"]');
    if (card) {
      card.classList.add("recommended");
      var badge = card.querySelector(".dl-badge");
      if (badge) badge.hidden = false;
    }
    if (osHint && LABELS[detected]) osHint.textContent = LABELS[detected];
  }

  // Match release asset file names produced by .github/workflows/release.yml and package.json.
  // Linux: agent-zoo_${version}_amd64.deb and Agent-Zoo-${version}.AppImage
  // Windows: Agent-Zoo-Setup-${version}.exe
  // macOS: Agent-Zoo-${version}-arm64.dmg
  var MATCHERS = {
    deb: function (name) { return /\.deb$/i.test(name); },
    appimage: function (name) { return /\.AppImage$/i.test(name); },
    win: function (name) { return /\.exe$/i.test(name) && !/\.blockmap$/i.test(name); },
    mac: function (name) { return /\.dmg$/i.test(name) && !/\.blockmap$/i.test(name); }
  };

  function safeUrl(url) {
    return typeof url === "string" && /^https:\/\/(github\.com|objects\.githubusercontent\.com)\//.test(url) ? url : FALLBACK_URL;
  }

  function fmtSize(bytes) {
    if (typeof bytes !== "number" || !isFinite(bytes) || bytes <= 0) return "";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  var statusEl = document.getElementById("release-status");
  var releasesLink = document.getElementById("releases-link");

  fetch(API_URL, { headers: { Accept: "application/vnd.github+json" } })
    .then(function (res) {
      if (!res.ok) throw new Error("status " + res.status);
      return res.json();
    })
    .then(function (rel) {
      var tag = typeof rel.tag_name === "string" ? rel.tag_name : "";
      var htmlUrl = safeUrl(rel.html_url);
      if (releasesLink && htmlUrl !== FALLBACK_URL) releasesLink.setAttribute("href", htmlUrl);
      if (statusEl && tag) {
        var date = rel.published_at ? new Date(rel.published_at).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "";
        statusEl.textContent = "Latest release: " + tag + (date ? " · " + date : "");
      }
      var assets = Array.isArray(rel.assets) ? rel.assets : [];
      Object.keys(MATCHERS).forEach(function (key) {
        var match = assets.find(function (a) { return a && typeof a.name === "string" && MATCHERS[key](a.name); });
        var btn = document.querySelector('.dl-btn[data-asset="' + key + '"]');
        var meta = document.querySelector('.dl-meta[data-meta="' + key + '"]');
        if (match && btn) {
          btn.setAttribute("href", safeUrl(match.browser_download_url));
          if (meta) {
            var size = fmtSize(match.size);
            meta.textContent = match.name + (size ? " · " + size : "");
          }
        } else if (btn) {
          btn.setAttribute("href", htmlUrl);
          if (meta) meta.textContent = "See latest release on GitHub";
        }
      });
    })
    .catch(function () {
      if (statusEl) statusEl.textContent = "Download from GitHub Releases";
    });
})();
