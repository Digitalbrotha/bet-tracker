# Bet Tracker

En enkel app för att följa varje aktie- och fondköp som ett eget *bet*. För varje köp skriver du ner:

- **en tes**, alltså varför du köper,
- **en exit-plan**: stop-loss om det inte går som tänkt,
- **en plan för att sälja av** i steg, med säljmål,
- **egna larm** vid valfria kurser.

Du ser kursutvecklingen från köpdagen med köp, försäljningar, stop-loss och mål inritade, och du får en push-notis till mobilen när en kurs passerar en gräns.

Appen är gratis att köra. Allt ligger i ett GitHub-repo:

| Del | Vad |
|---|---|
| `index.html`, `app.js`, `style.css` | Webbappen. Hostas på GitHub Pages och har inget byggsteg. |
| `bets.json` | Dina bets. Appen sparar hit via GitHub API. |
| `scripts/update.mjs` | Hämtar kurser från Yahoo Finance, kollar gränser och skickar notiser. |
| `.github/workflows/update.yml` | Kör skriptet var 15:e minut under börsdagar och publicerar sidan. |
| `data/` | Kurshistorik och larmlogg, som skrivs av workflowet. |

## Kom igång

1. **Skapa ett publikt repo** på GitHub, till exempel `bet-tracker`, och pusha den här mappen:
   ```sh
   git init -b main
   git add .
   git commit -m "Bet Tracker"
   git remote add origin https://github.com/<användare>/bet-tracker.git
   git push -u origin main
   ```
2. **Slå på Pages:** gå till *Settings → Pages → Build and deployment → Source* och välj **GitHub Actions**.
3. **Notiser:**
   - Installera appen **ntfy** (iOS/Android) och prenumerera på ett hemligt ämnesnamn som är svårt att gissa, till exempel `bets-fredrik-k8x2q9`. Alla som känner till namnet kan läsa notiserna.
   - Lägg in samma namn under *Settings → Secrets and variables → Actions → New repository secret*, med namnet `NTFY_TOPIC`.
4. **Kör workflowet en gång:** gå till *Actions → "Uppdatera kurser, larm & sida" → Run workflow*. Sidan finns sedan på `https://<användare>.github.io/bet-tracker/`.
5. **Koppla appen till repot:**
   - Skapa en [fine-grained token](https://github.com/settings/personal-access-tokens/new). Under *Repository access* väljer du *Only select repositories* och bara det här repot. Under *Permissions* sätter du **Contents: Read and write**.
   - Klistra in tokenen under ⚙ i appen. Den sparas bara i webbläsaren, så du gör det en gång per enhet.

## Tickers

Appen använder Yahoo Finance-tickers. Sök på [finance.yahoo.com](https://finance.yahoo.com):

- **Stockholmsbörsen:** `VOLV-B.ST`, `INVE-B.ST`, `EVO.ST`
- **USA:** `AAPL`, `NVDA`
- **Fonder:** många svenska fonder finns som `0P0000XXXX.ST`. Sök på fondens namn. Fondkurser uppdateras bara en gång per dag.

## Så fungerar larmen

Varje öppet bet har tre sorters gränser:

- **stop-loss**, som larmar när kursen går *under*,
- **säljmål**, som larmar när kursen går *över*,
- **egna larm**, där du själv väljer över eller under.

Ett larm skickas **en gång** när gränsen passeras. Det laddas om först när kursen har gått tillbaka minst 1 % på andra sidan, så du blir inte spammad när kursen svänger kring gränsen. Ändrar du en gräns räknas den som ett nytt larm.

Bra att veta:

- GitHubs schemalagda körningar kan bli försenade 5–15 minuter när det är hög belastning. Larmen är alltså inte i realtid, men gott nog för swing-trading och längre bets.
- GitHub pausar schemalagda workflows i repon som inte haft aktivitet på 60 dagar. Om det händer startar du dem igen under *Actions*.

## Köra lokalt

```sh
node scripts/update.mjs                         # hämta kurser (larm skrivs bara ut i terminalen)
NTFY_TOPIC=mitt-test node scripts/update.mjs    # testa riktiga notiser
python -m http.server 8000                      # öppna http://localhost:8000
```

## Integritet

Repot är publikt, så `bets.json` med köpkurser och antal syns för alla som letar upp det.
