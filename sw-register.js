if ("serviceWorker" in navigator) {
  window.addEventListener("load", async () => {
    try {
      await navigator.serviceWorker.register("./sw.js");
      console.log("BARODA MESSENGER : service worker activé");
    } catch (error) {
      console.error("Erreur service worker :", error);
    }
  });
}
