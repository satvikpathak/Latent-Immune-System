/* Runs before first paint so a saved light theme never flashes dark. app.js keeps the same key. */
try { if (localStorage.getItem("lis-theme") === "light") document.documentElement.dataset.theme = "light"; } catch (e) {}
document.documentElement.classList.add("js");
