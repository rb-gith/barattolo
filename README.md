# Barattolo

**A jar for two.** Little love notes that fall into your partner's jar: *Love you*, *Thinking of you*, *Good luck*, *Fighting!*, or one you write by hand. You fold the note yourself and flick it away; your partner shakes it out of the jar and unfolds it with their fingers. Read notes can be poured into little labelled jars on a Memories shelf.

**Un barattolo per due.** Bigliettini d'amore che cadono nel barattolo del tuo partner: *Ti amo*, *Ti penso*, *In bocca al lupo*, *Forza!*, oppure uno scritto a mano. Lo pieghi tu e lo lanci; il tuo partner lo fa uscire scuotendo il barattolo e lo apre con le dita. I biglietti letti finiscono in barattolini con un'etichetta, sulla mensola dei Ricordi.

👉 **https://rb-gith.github.io/barattolo/** — open in Chrome on Android, then ⋮ → *Install app*.

## How it works

- **Pairing, once, face to face:** one phone shows a QR code (valid 5 minutes, single use), the other scans it. The code carries a secret key and the name of a private mailbox. The key never travels over the internet.
- **Every note is locked on the phone** (AES-GCM, built into the browser) before it leaves. Only your partner's phone can open it.
- **The postman is [ntfy.sh](https://ntfy.sh)**, a free public notification service: locked notes wait there **up to 12 hours**. When your partner opens Barattolo, waiting notes fall into the jar. A note not picked up within 12 hours is gone — on purpose. Nothing rings.
- **No account, no ads, no tracking.** Your jar and Memories stay on your phone (with a backup file you can save). ntfy.sh sees only locked text and the mailbox name.
- **Forget partner** ends the pairing on both sides.

## Online and offline

**Works offline:** the app itself (its files are kept on the phone), the jar, your notes, Memories, folding and unfolding. You can open, shake, read and empty the jar with no connection.

**Needs the internet, only for three moments:**
1. **Pairing** — both phones, once, at the same time.
2. **Sending** — the note is locked on your phone, then dropped in the mailbox (ntfy.sh). Without internet you see "Couldn't send" and can flick again later.
3. **Collecting** — when you open the app, it checks the mailbox. Offline, nothing arrives; notes wait up to 12 hours.

## Privacy

Barattolo sends nothing except the locked notes and pairing messages, to ntfy.sh. It has no analytics and no account. See ntfy's own [privacy policy](https://docs.ntfy.sh/privacy/).

## Made with

- [Matter.js](https://brm.io/matter-js/) (MIT) for the jar's physics
- [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) by Kazuhiko Arase (MIT) for the pairing code

Both are stored in this repository; nothing is loaded from outside sites.

---

made by gionzana · ☕ [buy me a coffee](https://buymeacoffee.com/gionzana) · find more [apps by me](https://rb-gith.github.io/)
