/* Disco Bingo · configurazione
   Firebase e Spotify sono già compilati. Sono identificativi pubblici: possono stare nel sito.
   Non inserire mai qui il "Client secret" di Spotify.
   contact: un'email (o altro recapito) da mostrare nella pagina Privacy; se resta vuoto compare «chiedi all'host della partita». */
window.DISCO_CONFIG = {
  firebase: {
    apiKey: "AIzaSyDVy8Sl1ltqQbhC1Yi8aqwCTJnJmo8Z0Qc",
    authDomain: "disco-bingo.firebaseapp.com",
    databaseURL: "https://disco-bingo-default-rtdb.europe-west1.firebasedatabase.app",
    projectId: "disco-bingo",
    storageBucket: "disco-bingo.firebasestorage.app",
    messagingSenderId: "987101252244",
    appId: "1:987101252244:web:82ae6b445a503f959a4281"
  },
  spotifyClientId: "1241bfa1fac84f5e87a4f3fed090d3c2",
  contact: ""
};
