# Homeroom

A small, private school helper: class schedule, assignment tracker, and an AI study assistant.
It's a regular website (no proxy, no filter bypassing).

## What it does

- **Home:** a "Coming up" view of today's classes and the tasks due soonest.
- **Weekly schedule & calendar:** add your classes by day and time and see your week at a glance.
- **Tasks:** add assignments with due dates, check them off, and search them.
- **AI assistant:** a study helper powered by Claude that explains concepts, quizzes you, helps outline essays and plans your study time. Replies stream in as they're written.
- **Private sign-in:** only people with an access code can use it. An admin code unlocks an **Admin** page to add, name and revoke codes for friends or classmates.

## Use cases

- **Students** who want one place for their timetable, homework and a study buddy, without installing an app.
- **Exam prep:** ask the assistant to quiz you on a topic, make flashcard-style questions, or explain a problem step by step.
- **Planning a busy week:** paste your due dates into the chat and ask for a study plan.
- **Sharing with a small group:** give each friend or classmate their own access code, and revoke one without affecting anyone else.
- **Learning project:** a small, readable example of a serverless app on AWS Lambda + CloudFront with signed-cookie auth and a streaming Claude API integration.

## How it's built

- **Hosting:** one AWS Lambda function (serves the pages, the login and the chat) behind Amazon CloudFront, which gives the site its `https://dxxxxxxxx.cloudfront.net` address.
- **Data:** schedule and assignments are saved in each person's own browser (localStorage). Access codes live in a small DynamoDB table so you can manage them from the app's Admin page.
- **Secrets:** the Anthropic API key lives only in the Lambda's environment variables, never in the browser.
- **Cost:** within AWS's always-free tier for this kind of use ($0), plus Claude Haiku 5.5 usage (pennies a month).

```
public/              the website (index.html, app.js, styles.css, login.html, login.js)
src/app.js           routes: login gate, /api/login, /api/logout, /api/chat, static files
src/auth.js          sign-in + HMAC-signed session cookie (regular and admin)
src/codes.js         access-code storage (DynamoDB on AWS, .dev-codes.json locally)
src/chat.js          calls Claude and streams the reply
src/lambda.mjs       AWS Lambda entry point
src/dev-server.mjs   local dev server
scripts/build.mjs    builds homeroom-lambda.zip for upload
```

## Settings (environment variables)

| Name | What it is |
|---|---|
| `ANTHROPIC_API_KEY` | Your key from console.anthropic.com |
| `ADMIN_CODE` | Your admin code (8+ characters, ideally 12+). Signs you in with an extra **Admin** page for managing access codes. Can't be edited or removed from the app |
| `CODES_TABLE` | AWS only. Name of the DynamoDB table that holds access codes, e.g. `homeroom-codes` |
| `ACCESS_CODES` | Optional. Comma-separated codes that are copied into the table once, the first time it runs. After that, manage codes on the Admin page |
| `SESSION_SECRET` | Long random string that signs cookies. Changing it signs everyone out |
| `IMAGES_PER_DAY` | Optional. Image uploads each person (access code) gets per day in the assistant, resetting at midnight UTC. Default `10` |
| `IMAGES_PER_MESSAGE` | Optional. Most images in one message. Default `3` |
| `IMAGE_MAX_DIM` | Optional. Images are shrunk in the browser so the longest side is at most this many pixels (fewer pixels = cheaper). Default `1024` |
| `ORIGIN_SECRET` | AWS only. Long random string that CloudFront sends with each request, so the raw Lambda URL can't be used directly |

Generate random strings with:
`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## Run locally

```sh
npm install
cp .dev.vars.example .dev.vars   # fill in the settings
npm run dev                       # http://localhost:8788
```

Locally, access codes are stored in `.dev-codes.json` in the project folder instead of DynamoDB.

## Deploy to AWS (Lambda + CloudFront)

AWS's screens change from time to time. If a label doesn't match exactly, look for the setting with the same name.

### 0. Before you start
1. Create an AWS account at https://aws.amazon.com (it needs a card).
2. **Set a budget alert.** In the console, search **Budgets**, then **Create budget**, then **Use a template → Zero spend budget**, and enter your email. AWS emails you if anything ever costs money. (AWS has no hard spending cap, so this alert is your warning.)
3. Pick one region in the top-right corner, e.g. **US East (N. Virginia)**, and use it for every step.

### 1. Build the upload file
```sh
npm run build
```
This creates `homeroom-lambda.zip` in the project folder.

### 2. Create the Lambda function
1. Console → search **Lambda** → **Create function**.
2. **Author from scratch**. Function name: `homeroom`. Runtime: the newest **Node.js** offered (22.x or later). Architecture: **arm64**. Leave the execution role as **Create a new role with basic Lambda permissions**. Click **Create function**.
3. **Code** tab → **Upload from** → **.zip file** → choose `homeroom-lambda.zip` → **Save**.
   Under **Runtime settings**, the handler must be `index.handler` (that's the default).
4. **Configuration** tab → **General configuration** → **Edit**: Memory **256 MB**, Timeout **1 min 0 sec** → **Save**.
   (The default 3-second timeout would cut chat replies off.)
5. **Configuration** → **Environment variables** → **Edit** → **Add environment variable**, four times:
   - `ANTHROPIC_API_KEY` = your key (same as in `.dev.vars`)
   - `ACCESS_CODES` = your code(s)
   - `SESSION_SECRET` = a long random string
   - `ORIGIN_SECRET` = a **new** long random string. Keep it handy for step 3.
   → **Save**.
6. **Configuration** → **Function URL** → **Create function URL**:
   - Auth type: **NONE**
   - Open **Additional settings** → Invoke mode: **RESPONSE_STREAM** (makes chat replies stream in)
   - Leave CORS off → **Save**.
7. Copy the **Function URL** (looks like `https://abc123.lambda-url.us-east-1.on.aws/`). If you open it in a browser it should say **Forbidden**. That's correct: it only answers requests coming through CloudFront.

### 3. Create the CloudFront distribution
1. Console → search **CloudFront** → **Create distribution**. If it asks you to choose a pricing plan, pick **Free** (or pay-as-you-go; both are $0 at this usage).
2. **Origin**
   - Origin domain: paste the Function URL **without** `https://` and without the trailing `/`, e.g. `abc123.lambda-url.us-east-1.on.aws`
   - Protocol: **HTTPS only**
   - Origin access: **Public** (don't use "Origin access control"; it breaks sign-in and chat for Lambda URLs)
   - **Add custom header**: Header name `x-origin-secret`, Value = your `ORIGIN_SECRET`
3. **Default cache behavior**
   - Viewer protocol policy: **Redirect HTTP to HTTPS**
   - Allowed HTTP methods: **GET, HEAD, OPTIONS, PUT, POST, PATCH, DELETE**
   - Cache key and origin requests: **Cache policy and origin request policy**
     - Cache policy: **CachingDisabled**
     - Origin request policy: **AllViewerExceptHostHeader** (needed so cookies reach the Lambda; forwarding the Host header would break it)
   - Response headers policy: none
4. **Web Application Firewall (WAF)**: **Do not enable security protections** (it costs extra).
5. Leave everything else as is → **Create distribution**.
6. Wait until **Last modified** changes from "Deploying" to a date (about 5 minutes). Your site is the **Distribution domain name**: `https://dxxxxxxxxxxxx.cloudfront.net`.

### 4. Try it
Open the cloudfront.net address, sign in with one of your codes, add a class, add a task, and ask the assistant something.

### 5. Admin page and the access-code table
1. **Create the table.** Console → search **DynamoDB** → **Tables** → **Create table** (same region as the Lambda).
   - Table name: `homeroom-codes`
   - Partition key: `id`, type **String**. No sort key.
   - Table settings: **Customize settings** → Read/write capacity: **Provisioned**. Turn **Auto scaling off** for both reads and writes, and set each to **1** unit. (Free: the always-free tier covers 25.)
   - **Create table**. Open it and copy its **ARN** from **General information → Additional info** (looks like `arn:aws:dynamodb:us-east-1:123456789012:table/homeroom-codes`).
2. **Let the Lambda use it.** Lambda → `homeroom` → **Configuration** → **Permissions** → click the **Role name** (opens IAM). **Add permissions** → **Create inline policy** → **JSON** tab, paste this with your ARN, then **Next**, name it `homeroom-codes-access`, **Create policy**:
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Action": ["dynamodb:Scan", "dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:DeleteItem"],
       "Resource": "PASTE-YOUR-TABLE-ARN-HERE"
     }]
   }
   ```
3. **Add two environment variables** (Lambda → **Configuration** → **Environment variables** → **Edit**):
   - `CODES_TABLE` = `homeroom-codes`
   - `ADMIN_CODE` = a long code only you know (12+ characters)

   Keep `ACCESS_CODES` for now: its codes get copied into the table the first time the app runs.
4. **Upload the new zip** (Code → Upload from → .zip file → Save).
5. **Check it.** Sign in with your admin code in a private window. **Admin** appears in the sidebar and lists your codes, labeled "Imported". Give them names.
6. **Tidy up (recommended).** Once the codes show on the Admin page, delete the `ACCESS_CODES` variable. If the table is ever unreachable, the app falls back to that list, so old codes left there could let removed people back in during an outage.

## Updating

- **Code changes:** `npm run build`, then Lambda → **Code** → **Upload from → .zip file** → **Save**.
- **Add, rename or remove a code:** sign in with your admin code → **Admin**. Removing or changing a code signs that person out within about a minute.
- **Change the API key or admin code:** Lambda → **Configuration → Environment variables → Edit**. Takes effect within seconds, no rebuild needed.
- **Sign everyone out:** change `SESSION_SECRET`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| cloudfront.net page says **Forbidden** | The CloudFront custom header name or value doesn't exactly match `ORIGIN_SECRET` |
| Signing in just returns to the login page | Origin request policy must be **AllViewerExceptHostHeader** |
| 502 / 403 error from CloudFront | Origin domain must be the bare Lambda URL host; protocol HTTPS only; origin request policy must **not** forward the Host header |
| Chat says "Something went wrong", or replies stop early | Timeout must be 1 minute; check logs (below) |
| "Server misconfigured" | `SESSION_SECRET` missing or shorter than 16 characters |
| "API key isn't valid" / "spending limit" | Check the key and billing at console.anthropic.com |
| Admin page: "Couldn't reach the access-code database" | `CODES_TABLE` must match the table name exactly; the table must be in the same region as the Lambda; the policy's Resource must be the table's ARN |
| Admin page says "Read-only for now" | `CODES_TABLE` isn't set on the Lambda |
| No **Admin** in the sidebar | Sign out and back in with the admin code; `ADMIN_CODE` must be at least 8 characters |

**Logs:** Lambda → **Monitor** → **View CloudWatch logs**.

## Notes

- Sessions last 30 days (HttpOnly, Secure, SameSite=Strict cookie).
- A wrong code waits about a second before answering. Still, pick codes that are hard to guess (e.g. three random words).
- The assistant uses `claude-haiku-5-5` at low effort, replies capped at 2,048 tokens. Change these at the top of `src/chat.js`.
- The assistant accepts photos (attach button, or paste a screenshot). They are shrunk to 1024px and sent only with the message they were attached to, never re-sent on later turns. Daily counts are stored in the access-code table as `usage#...` rows, which the Admin page ignores.
- Chat history is kept per browser tab. **New chat** clears it.
- The assistant can't see your schedule or tasks yet. Paste them in when you want help planning.

## Ideas for later

Let the assistant see your schedule and tasks, reminders, syncing across devices, streaks, grades.
