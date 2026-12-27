if ("serviceWorker" in navigator) {
  window.addEventListener("load", async () => {
    try {
      await navigator.serviceWorker.register("./sw.js");
      console.log("LOVE Messenger : service worker activé");
    } catch (error) {
      console.error("Erreur service worker :", error);
    }
  });
}
