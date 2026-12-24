# Attivare account e sincronizzazione

**Per ora l'accesso è nascosto nell'app.** Per mostrarlo: `SHOW_LOGIN = true` in `src/index.ts`.

Serve un indirizzo https dove mettere l'app, per esempio `https://TUONOME.github.io/card-book/`. Un file aperto dal computer e la versione dentro Claude non possono usare l'accesso con Google.

## 1. Supabase
1. Crea un progetto su https://supabase.com, in una regione europea.
2. Apri **SQL Editor**, incolla tutto `supabase/schema.sql` e premi **Run**.
3. In **Authentication > URL Configuration** metti l'indirizzo esatto dell'app in **Site URL** e in **Redirect URLs**, barra finale compresa. Per le prove aggiungi `http://localhost:3000/**`.
4. In **Authentication**, fra i provider, apri **Google** e copia la **Callback URL**. Lascia la pagina aperta.

## 2. Google Cloud
1. Su https://console.cloud.google.com crea un progetto e configura **Google Auth Platform**: nome dell'app, email, pubblico **Esterno**.
2. In **Clients** crea un client **Web application**.
   - **Authorized JavaScript origins**: solo il dominio, per esempio `https://TUONOME.github.io`
   - **Authorized redirect URIs**: la Callback URL copiata da Supabase
3. Copia **Client ID** e **Client Secret** nella pagina Google di Supabase, attiva il provider e salva. Il secret sta solo lì.
4. Negli ambiti servono `openid`, email e profilo.
5. Finché l'app è in modalità test entrano solo gli utenti che elenchi tu. Per aprirla a tutti, pubblicala da **Audience**.

## 3. App
Da Supabase prendi l'**indirizzo del progetto** e la **chiave pubblica** (`sb_publishable_…`). È fatta per stare nella pagina: i dati sono protetti dalle regole di accesso. La chiave segreta (`sb_secret_…` o `service_role`) non va mai usata qui, e l'app la rifiuta.

- Senza ricompilare: in `raccoglitore-carte.html` cerca `cloud-config` e riempi `{"url": "https://….supabase.co", "key": "sb_publishable_…"}`.
- Oppure: `make build SUPABASE_URL=https://….supabase.co SUPABASE_KEY=sb_publishable_…`

In questo repository i valori sono già in `src/index.html`. Per usare un altro progetto Supabase:

- Con GitHub Pages: in **Settings > Secrets and variables > Actions > Variables** crea `SUPABASE_URL` e `SUPABASE_KEY`, poi rilancia il workflow **Pubblica** dalla scheda **Actions**.

Nei primi due casi pubblica il file come `index.html`.

## Verifica
Accedi dal telefono e dal PC con lo stesso account, aggiungi una carta da una parte e premi **Sincronizza ora** nella sezione Dati dall'altra.

## Da sapere
- I progetti gratuiti vengono sospesi dopo una settimana di inattività e si riattivano dal pannello. Nel frattempo l'app lavora in locale.
- Il piano gratuito non include i backup automatici: usa **Salva backup**.
- **Elimina dal server** cancella le carte dell'utente. L'account (email) si elimina da **Authentication > Users**, che toglie anche le sue carte.
- Se apri l'app ad altri, conservi le loro email: serve una breve informativa sulla privacy.
