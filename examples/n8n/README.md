# Send a hiring signal from n8n

A no-code way to bring in news. n8n finds a job posting, signs it and sends it to the kit. The kit still scores it, checks it and waits for a person.

![Schedule, job postings, build the signal, sign it, send it](flow.svg)

## Set it up

1. In the kit's `.env`, set `GTM_WEBHOOK_SECRET` to a long random string. Then run `pnpm gtm serve fieldnote`.
2. In n8n, choose **Import from file** and pick `hiring-signal.json`.
3. Open **Sign it**. Add a Crypto credential, and put the same string in its HMAC secret.
4. Press **Execute workflow**. The last step shows what the kit decided, such as "waiting for a person".

It starts with one made-up posting, so you can try it before you have an Apollo key.

## Use real postings

1. Open **Job postings from Apollo (off)** and put the company's Apollo id in the address.
2. Add a Header Auth credential. Its name is `x-api-key` and its value is your key.
3. Turn the step on. Each run costs one Apollo credit.
4. Open **Build the signal** and change the company, the job titles and the signal type to match the customer's `signals.yaml`.

## Good to know

- **n8n has to be able to reach the kit.** Run both on the same computer. If n8n runs in the cloud, you need a tunnel that you control. The approval page has no sign-in, so let the tunnel pass only `/<customer>/signals`.
- **If n8n runs in Docker,** `localhost` means the container. Use the address of your computer instead.
- **The body is sent exactly as it was signed.** That is why it goes out as raw text. If n8n rebuilt it, the signature would not match.
- **A signal can be sent once.** The posting's id becomes the signal's id, so a second run is refused as a repeat.
- **A signature lasts five minutes.** If the clocks differ by more than that, the kit refuses it.

`build.mjs` writes the workflow file. A test in this repository signs a signal the same way and checks that the kit accepts it.
