# AI helpers

Optional helpers that use a language model you host yourself, or a hosted service you give an access key for. They are off until an administrator turns them on. They only suggest. A technician reads and sends everything.

![AI helper settings](images/ai-settings.png)

## What they do

- Summarize: a short summary of a long ticket.
- Draft a reply: puts a polite draft in the reply box. Edit it, then send.
- Suggest category and priority: shows a suggestion with an Apply button. Nothing changes until you press it.

![AI helpers on a ticket](images/ai-ticket.png)

## What is sent, and what is not

- Only the ticket subject, description and recent replies go to your model server. Internal notes go only to the summary helper.
- Email addresses and phone numbers are replaced, and requester names are not sent.
- Tickets marked CJIS are never sent. The helper answers that it is not used on them.
- A ticket a person is not allowed to see (see Ticket visibility) cannot be used either.
- The audit log records who used a helper on which ticket. It does not store the text.
- Each person is limited to 20 requests a minute.

## Set it up with Docker

1. On the server, start the model container next to the help desk: `docker compose -f docker-compose.https.yml -f docker-compose.ai.yml up -d`.
2. Download a model once: `docker exec ollama ollama pull llama3.1:8b`. A model of this size needs about 8 GB of memory. A graphics card makes it much faster. See the comments in `docker-compose.ai.yml`.
3. In the help desk, open Settings, then AI helpers.
4. Keep the server address `http://ollama:11434` and the model name, select Test connection, and turn on "Turn on AI helpers". Select Save.
5. Open a ticket. The helper buttons appear above the reply box.

On a Portainer stack, add the `ollama` service from `docker-compose.ai.yml` to the same stack.

## Other model servers

Choose "OpenAI-compatible" for llama.cpp or vLLM. The address is the server root, and the help desk calls `/v1/chat/completions`.

## Hosted services with an access key

Some services need a key, such as Cloudflare Workers AI. These steps use Cloudflare as the example.

1. In the Cloudflare dashboard, open Workers AI and create an API token that can use Workers AI. Copy your account ID.
2. In the help desk, open Settings, then AI helpers.
3. Set Server type to OpenAI-compatible.
4. Set the server address to `https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1`.
5. Set the model name, for example `@cf/meta/llama-3.1-8b-instruct-fp8`.
6. Paste the token into Access key, select Test connection, turn the helpers on and select Save.

How the key is handled:

- It is stored encrypted and is never shown again. To replace it, type a new one. To remove it, tick "Remove the saved key".
- It is only sent over https. An http address is accepted with a key only when it points at the same machine.
- The audit log records that a key was set, never the key.

What to weigh before using a hosted service:

- Ticket text leaves your network. Emails, phone numbers and requester names are still removed, and CJIS tickets are still never sent, but the text itself goes to the provider. Get approval first.
- Free plans have a daily limit. When it is reached the helpers show "the limit is reached" and the rest of the help desk keeps working.
- If a hosted model refuses JSON mode, the category suggestion is asked again as plain text.

## Limits

- Answers can be wrong. Small models are weaker than hosted ones. Always read before sending or applying.
- If the model server is slow or down, the buttons show an error and the rest of the help desk works as before.
- Removing names and numbers is pattern based and not perfect. Do not point this at a server you do not control.
- Tested here against a stand-in model server, not a real Ollama install or a real Cloudflare account.
