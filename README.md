# Workflow Pro
A cloud-synced task manager with push notifications and an AI assistant.

**Workflow Pro** is an offline-first task manager. Tasks are written to IndexedDB first and synced to Firebase when the device is online. It sends push notifications through Firebase Cloud Functions, and an AI assistant (Gemini 2.5 Flash) turns a goal into a dated task roadmap.

**Live deployment:** [workflowpro-alpha.vercel.app](https://workflowpro-alpha.vercel.app/)

---

## Tech stack

![Firebase](https://img.shields.io/badge/Firebase-039BE5?style=for-the-badge&logo=Firebase&logoColor=white)
![Cloud Functions](https://img.shields.io/badge/Cloud_Functions-FFCA28?style=for-the-badge&logo=firebase&logoColor=black)
![Web Push](https://img.shields.io/badge/Web_Push-4285F4?style=for-the-badge&logo=google-chrome&logoColor=white)
![JavaScript](https://img.shields.io/badge/javascript-%23323330.svg?style=for-the-badge&logo=javascript&logoColor=%23F7DF1E)
![HTML5](https://img.shields.io/badge/html5-%23E34F26.svg?style=for-the-badge&logo=html5&logoColor=white)
![CSS3](https://img.shields.io/badge/css3-%231572B6.svg?style=for-the-badge&logo=css3&logoColor=white)
![PWA](https://img.shields.io/badge/PWA-5A0FC8?style=for-the-badge&logo=pwa&logoColor=white)
![Service Worker](https://img.shields.io/badge/Service_Worker-000000?style=for-the-badge&logo=pwa&logoColor=white)
![Gemini AI](https://img.shields.io/badge/Gemini_AI-4285F4?style=for-the-badge&logo=google&logoColor=white)
![EmailJS](https://img.shields.io/badge/EmailJS-FF6B35?style=for-the-badge&logo=gmail&logoColor=white)
![GitHub Pages](https://img.shields.io/badge/github%20pages-121013?style=for-the-badge&logo=github&logoColor=white)

---

## Features

### AI Task Assistant
* **Floating AI panel**: the ✦ button opens a slide-in chat panel
* **Goal → roadmap**: describe a goal (e.g. "I want to learn Java") and the AI returns a task roadmap with dates, categories, and recurrence
* **Preview before adding**: review the suggested tasks, remove the ones you don't want, then add the rest with one tap
* **Multi-turn conversation**: the AI keeps the session, so you can ask it to change, extend, or revise the roadmap
* **Gemini 2.5 Flash**: free tier, called through the `geminiProxy` Cloud Function, which holds the API key

### Account security and recovery
* **Recovery email**: add and verify a real email under Profile → Account
* **OTP verification**: a 6-digit OTP is sent through EmailJS to verify the recovery email
* **Forgot password**:
  1. Enter username → OTP sent to verified recovery email
  2. Enter OTP → new password fields appear
  3. Set new password → automatically logged in
* **Cloud Function password reset**: the Firebase Admin SDK updates the password server-side
* **Re-authentication**: changing the password in Profile requires the current one
* **Post-signup prompt**: a popup after signup asks for a recovery email

### Profile and settings panel
* **Profile panel**: slides in from the right and holds all settings
* **Avatar**: generated from the username's initial; shown in the top nav and the panel header
* **Change password**: inline, with re-authentication first
* **Recovery email row**: a ✓ Verified or ! Unverified badge, with the OTP flow inline
* **Notification controls**:
  - Toggle daily morning summary on/off
  - Set the daily summary time (default 7:00 AM)
  - Toggle 1-hour reminder on/off
  - Toggle 10-minute reminder on/off
* **App preferences**:
  - Dark/light mode toggle (shares state with the theme toggle in the nav)
  - Week start day, Sunday or Monday (the bar graph reorders immediately)
  - Default task time, pre-filled when adding a task
* **Account actions**: logout with confirmation; account deletion with password check
* **Cloud-persisted settings**: preferences are saved to `users/{userId}/settings` in Firebase and sync across devices

### Recurring tasks
* **Repeat options**: none, daily, weekly, monthly
* **Auto-spawn**: completing a task creates the next occurrence with the correct date
* **Badges**: 🔁 daily, 📅 weekly, 🗓️ monthly on task cards
* **Date logic**: uses local date parts instead of `toISOString()`, which shifts dates across timezones

### Daily morning summary
* **Configurable time**: default 7:00 AM
* **Body**: lists up to 5 tasks with times, then "…and N more"
* **Two delivery paths**: a Firebase Cloud Function when the app is closed, `setTimeout` when it is open
* **Optional**: can be turned off in Profile

### Offline-first architecture
* **Local-first writes**: every operation writes to IndexedDB first, so the UI does not wait on the network
* **Background sync**: changes made offline are queued and synced when the device reconnects
* **Conflict resolution**: a merge strategy that keeps both local and server state
* **Network status**: connection state is shown in the analytics header
* **IndexedDB storage**: the full task state is stored in the browser

### Push notifications
* **Background delivery**: reminders arrive when the app is closed
* **Schedule**:
  - 🌅 **Daily summary**: morning list of today's tasks, at a configurable time
  - ⏰ **1-hour warning**: 55–65 min before the task is due
  - ⚡ **10-minute warning**: 8–12 min before the task is due
* **Firebase Cloud Functions**: a serverless function checks tasks every 5 minutes
* **Devices**: desktop, mobile PWA, and tablet
* **Timezone**: Asia/Kolkata (UTC+5:30)
* **VAPID**: web push with VAPID authentication
* **Auto-subscribe**: the app subscribes to push as soon as notification permission is granted
* **Stale subscriptions**: removed automatically on 410/404 responses

### Start and end time
* **Start → end**: each task takes a start and an end time in a `__:__ → __:__` widget
* **Optional fields**: start only, end only, or both
* **Display**: task cards show `(09:00 → 10:30)`, `(start: 09:00)`, or `(end: 10:30)`

### Weekly dashboard
* **Week start**: the bar graph and weekly cards reorder when the setting changes
* **Week view toggle**: one click switches between Today and Week views
* **Progress circles**: one SVG completion circle per day
* **7-day overview**: one card per day with that day's completion
* **Task lists on the cards**: tasks can be completed from the week cards
* **Animations**: cards appear with a 100 ms stagger; progress circles fill with cubic-bezier easing
* **Live updates**: progress updates without a page reload
* **Category filters**: apply in this view too

### Task management
* **Scheduling**: tasks can have start and end times
* **Default task time**: pre-filled when adding a task; set in Profile
* **Overdue detection**: tasks whose time has passed move to the Overdue column
* **Three-column Kanban**:
  - 🔴 **Overdue**: past dates, plus today's tasks whose time has passed
  - ⏳ **Current**: today's tasks
  - 📅 **Incoming**: future tasks
* **Auto-archive**: completed tasks leave the main view and appear in History
* **Revert**: unticking a completed task makes it active again
* **History**: the History button lists completed tasks grouped by date

### Analytics
* **Weekly bar graph**: custom-built, with a "Liquid Grow" animation
* **Week start**: the days reorder (Sun→Sat or Mon→Sun) according to the profile setting
* **Two layers**:
  - transparent bars: planned tasks per day
  - gradient-filled bars: completed tasks
* **Progress meter**: SVG completion percentage, animated on change
* **Scrollbar**: the task list scrollbar in day cards uses the primary green

### Themes
* **Toggle**: in the top nav and in the Profile panel
* **Stealth Mode (dark)**: dark theme
* **Command Mode (light)**: light theme with glassmorphism
* **Persistence**: the choice is saved to localStorage
* **Transitions**: 0.3 s on color changes

### Cloud sync
* **Multi-device**: changes appear on all signed-in devices
* **Firebase Realtime Database**: Asia-Southeast region
* **Settings**: profile preferences sync through Firebase

### Authentication
* **Firebase Auth**: email/password
* **Password change**: re-authenticates with the current password first
* **Account deletion**: all user data is deleted from Firebase before the account
* **Show/hide password** toggle
* **Sessions**: stay signed in after the first login

### Categories
* **Four categories**: Work, Home, Personal, Urgent
* **Colors**:
  - Work: `#0984e3` (Blue)
  - Home: `#6c5ce7` (Purple)
  - Personal: `#00b894` (Teal)
  - Urgent: `#d63031` (Red)
* **Filter**: by category, in every view

### Progressive Web App
* **Full screen**: runs without browser chrome once installed
* **Service worker**: handles caching and push notifications
* **Offline**: core features work without a connection
* **Swipe**: left/right changes the week on mobile

#### Android (Chrome)
Chrome reads the manifest and shows an **"Install App"** banner at the bottom of the screen. Tap it to install.

> If you dismissed the banner, use the browser menu ⋮ → **"Install App"**.

#### iOS (Safari)
Safari has no automatic install prompt, so install by hand:

1. Open the site in **Safari** (not Chrome — Chrome on iOS cannot install PWAs)
2. Tap the **Share** button ⬆️ at the bottom of the screen
3. Scroll down and tap **"Add to Home Screen"**
4. Confirm the name and tap **"Add"**

> **Note**: push notifications on iOS need iOS 16.4+ and the PWA installed to the home screen.

---

## Architecture and data flow

### Offline-first strategy
```
User Action → IndexedDB (Instant) → UI Update → Cloud Sync (Background)
                    ↓
              Sync Queue (if offline)
                    ↓
              Auto-Process (when online)
```

### Push notifications
```
Firebase Cloud Functions (Every 5 min, Asia/Kolkata)
         ↓
    For each user:
         ↓
    ┌─── Is it summary time window? ──► Send daily summary
    │
    └─── For each task due today with a time:
              ├── 55–65 min away? ──► "⏰ Task Due in 1 Hour"
              └── 8–12 min away?  ──► "⚡ Task Due in 10 Minutes"
```

### Forgot password
```
User enters username
         ↓
App reads userIndex/{username} (public Firebase node)
         ↓
Finds verified recovery email
         ↓
EmailJS sends 6-digit OTP to Gmail
         ↓
User enters OTP → verified in memory
         ↓
User sets new password
         ↓
App writes passwordResets/{username} to Firebase DB
         ↓
Cloud Function (handlePasswordReset) picks it up
         ↓
admin.auth().updateUser() — secure server-side update
         ↓
App signs in automatically with new password
```

### AI assistant
```
User describes goal
         ↓
Gemini 2.5 Flash generates JSON task roadmap
         ↓
App parses JSON → renders preview cards
         ↓
User removes unwanted tasks → Add all → Firebase
```

### Profile settings
```
User changes setting in Profile Panel
         ↓
saveSetting(key, value) called
         ↓
userSettings object updated in memory
         ↓
Value written to Firebase: users/{uid}/settings/{key}
         ↓
Live effect applied immediately:
  weekStart     → updateBarGraphDayLabels() + renderTasks()
  summaryTime   → scheduleDailySummary() rescheduled
  defaultTime   → task time input pre-filled
  notify toggles→ respected on next notification schedule
```

### Weekly dashboard rendering
```
User Clicks "Week View" (or changes weekStart in Profile)
         ↓
Calculate week start using: (currentDay - weekStartDay + 7) % 7
         ↓
Reorder day labels: [Mon, Tue, Wed, Thu, Fri, Sat, Sun] if Monday
         ↓
For each of 7 days:
  - Filter tasks by date
  - Calculate completion percentage
  - Render circular progress (SVG)
  - Display themed scrollable task list
         ↓
Staggered animations (100ms cascade)
```

---

## Logic

### 1. Task status

$$
\text{Status} = \begin{cases}
\text{Overdue} & \text{if } (date < today) \lor (date = today \land time < now) \\
\text{Current} & \text{if } date = today \\
\text{Incoming} & \text{if } date > today
\end{cases}
$$

### 2. Notification timing

$$
t_{until} = t_{task} - t_{now}
$$

$$
\text{Send Notification} = \begin{cases}
\text{Daily Summary} & \text{if } t_{now} \in [T_{summary}, T_{summary} + 5\text{min}] \\
\text{1-hour alert} & \text{if } 55\text{min} \leq t_{until} \leq 65\text{min} \\
\text{10-min alert} & \text{if } 8\text{min} \leq t_{until} \leq 12\text{min}
\end{cases}
$$

### 3. Week start

$$
\text{offset} = (currentDay - weekStartDay + 7) \mod 7
$$

$$
\text{weekStart} = today - \text{offset} + (weekOffset \times 7)
$$

### 4. Weekly progress

$$
P_{day} = \left( \frac{n_{completed}}{n_{total}} \right) \times 100
$$

### 5. Timezone
```javascript
const indiaTime = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
```

### 6. Next date of a recurring task
```javascript
// Uses local date parts, not toISOString(), to avoid the UTC shift
const nextDate = new Date(year, month, day + 1); // for daily
```

---

## Firebase security rules

```json
{
  "rules": {
    "users": {
      "$uid": {
        ".read": "$uid === auth.uid",
        ".write": "$uid === auth.uid",
        "tasks": {
          ".read": "$uid === auth.uid",
          ".write": "$uid === auth.uid"
        },
        "pushSubscriptions": {
          ".read": "$uid === auth.uid",
          ".write": "$uid === auth.uid"
        }
      }
    },
    "userIndex": {
      "$username": {
        ".read": true,
        ".write": "auth !== null && (!data.exists() || data.child('uid').val() === auth.uid)"
      }
    },
    "passwordResets": {
      "$username": {
        ".read": true,
        ".write": true
      }
    }
  }
}
```

---

## Deployment

### 1. Firebase project

1. Go to [Firebase Console](https://console.firebase.google.com/)
2. Create a project
3. Enable **Realtime Database** (Asia-Southeast region)
4. Enable **Authentication** → Email/Password
5. Upgrade to the **Blaze plan** (pay-as-you-go; the free tier covers personal use)

### 2. Gemini API key (free)

1. Go to [aistudio.google.com](https://aistudio.google.com) → Get API Key → Create API key in new project
2. Store the key in the `geminiProxy` Cloud Function's config. `index.html` calls the function and never holds the key.

### 3. EmailJS (free, 200 emails/month)

1. Sign up at [emailjs.com](https://emailjs.com) → connect Gmail service
2. Create email template with variables `{{to_email}}`, `{{username}}`, `{{otp}}`, `{{time}}`
3. Copy **Service ID**, **Template ID**, **Public Key**
4. Update in `index.html`:
```javascript
emailjs.init("YOUR_PUBLIC_KEY");
await emailjs.send('YOUR_SERVICE_ID', 'YOUR_TEMPLATE_ID', { ... });
```

### 4. Cloud Functions

```bash
npm install -g firebase-tools
firebase login
firebase init functions   # select JavaScript, install deps
cd functions
npm install web-push
```

Generate VAPID keys:
```bash
npx web-push generate-vapid-keys
```

Update `functions/index.js` and `index.html` with your VAPID keys, then deploy:
```bash
firebase deploy --only functions
```

### 5. GitHub Pages
Push `index.html`, `sw.js`, `manifest.json`, and the icons to your repo, then enable Pages under **Settings → Pages → main branch**.

---

## Data structure

### Task
```javascript
{
  id: "1738764523000",
  name: "Learn Java basics",
  cat: "work",              // work | home | personal | urgent
  date: "2026-03-10",
  startTime: "09:00",       // optional
  endTime: "10:30",         // optional
  recur: "weekly",          // daily | weekly | monthly | null
  completed: false,
  completedAt: null,
  notifSent: { "1hr": true, "10min": true }
}
```

### User settings
```javascript
// Stored at: users/{userId}/settings
{
  dailySummaryEnabled: true,
  dailySummaryTime: "07:00",
  notify1Hour: true,
  notify10Min: true,
  weekStart: 0,             // 0 = Sunday, 1 = Monday
  defaultTaskTime: "09:00",
  username: "ankit"
}
```

### Push subscription
```javascript
// Stored at: users/{userId}/pushSubscriptions/{subscriptionId}
{
  endpoint: "https://fcm.googleapis.com/fcm/send/...",
  expirationTime: null,
  keys: { p256dh: "...", auth: "..." }
}
```

### Recovery email
```javascript
// Stored at: users/{userId}/recoveryEmail
{
  email: "user@gmail.com",
  verified: true,
  otp: null,
  otpExpiry: null
}
```

### User index (public, used by forgot password)
```javascript
// Stored at: userIndex/{username}
{
  uid: "firebase_user_uid",
  recoveryEmail: "user@gmail.com",
  verified: true
}
```

---

## UI reference

### Elements by view
| Element | Today view | Week view |
|---------|:---:|:---:|
| Bar Graph | ✅ | ❌ |
| Category Filters | ✅ | ❌ |
| Add Task Input | ✅ | ❌ |
| 7-Day Cards | ❌ | ✅ |
| Kanban Board | ✅ | ❌ |

### Notification schedule
| Notification | When | Configurable |
|---|---|:---:|
| 🌅 Daily Summary | User-set time (default 7 AM) | ✅ |
| ⏰ 1-Hour Reminder | 55–65 min before task | ✅ |
| ⚡ 10-Min Reminder | 8–12 min before task | ✅ |

### Animations
- **Profile panel**: slides in from the right, 0.35 s cubic-bezier
- **Week cards**: 100 ms stagger
- **Progress circles**: 1.2 s cubic-bezier fill
- **Task toggle**: opacity and strikethrough
- **Theme switch**: 0.3 s color transition
- **Bar graph days**: reorder immediately when the week start changes

---

## Cost

| Service | Monthly Usage | Free Tier | Cost |
|---------|:---:|:---:|:---:|
| Cloud Functions | ~8,640 calls | 125,000/month | ✅ FREE |
| Realtime Database | Read/Write ops | 100GB/month | ✅ FREE |
| Authentication | User sign-ins | Unlimited | ✅ FREE |
| Hosting (GitHub Pages) | Static files | Unlimited | ✅ FREE |
| Gemini 2.5 Flash | AI requests | 250/day | ✅ FREE |
| EmailJS | OTP emails | 200/month | ✅ FREE |

Estimated monthly cost: $0.00

---

## Version history

### v4.0.0: AI assistant, account recovery, rename to Workflow Pro (Mar 2026)

**New features:**
- ✅ **AI assistant**: Gemini 2.5 Flash goal → task roadmap generator
- ✅ **Forgot password**: username → OTP → new password → auto login
- ✅ **Recovery email**: add and verify a Gmail address in Profile
- ✅ **EmailJS**: OTP emails to the user's Gmail (free tier)
- ✅ **Cloud Function password reset**: `handlePasswordReset` uses the Firebase Admin SDK
- ✅ **Post-signup prompt** for a recovery email
- ✅ **Recurring tasks**: daily, weekly, monthly; the next one is created on completion
- ✅ **Start → end time picker** on every task
- ✅ **Renamed**: Mission Control Pro → **Workflow Pro**

**Technical changes:**
- ⚡ `userIndex` public node: username lookup without scanning all users
- ⚡ Usernames are lowercased in all index operations
- ⚡ UTC timezone bugs fixed: all date operations use local date parts
- ⚡ Best streak scans all-time data, not just the current month
- ⚡ AI JSON parser accepts truncated responses

### v3.0.0: profile, settings, notifications (Feb 2026)
- ✅ Profile panel with avatar, password change, and all preferences
- ✅ Daily summary (7 AM default, configurable)
- ✅ Notification toggles (daily summary, 1-hour, 10-min)
- ✅ Week start setting; bar graph and cards reorder immediately
- ✅ Default task time pre-fill
- ✅ Account deletion with password confirmation

### v2.0.0: push notifications, weekly dashboard (Feb 2026)
- ✅ Firebase Cloud Functions as the push notification backend
- ✅ Web Push API with VAPID authentication
- ✅ Weekly dashboard with SVG progress circles
- ✅ Time-based task categorization (overdue/current/incoming)

### v1.0.0: core task management (Jan 2025)
- Basic task CRUD with Firebase Realtime Database
- Category filtering, dark/light theme
- Weekly bar graph analytics

---

## Known issues and roadmap

### Limitations
- iOS limits background notifications for PWAs
- On mobile, push notifications need the installed PWA; browser tabs don't receive them
- Service Worker requires HTTPS (GitHub Pages provides this)
- EmailJS free tier limited to 200 emails/month
- Gemini free tier limited to 250 AI requests/day

### Planned
- [ ] Natural language task add ("meeting tomorrow at 3pm")
- [ ] Smart AI category/time suggestions
- [ ] Daily AI debrief at 9 PM
- [ ] Task priority levels
- [ ] Drag-and-drop reordering
- [ ] Export to CSV/JSON
- [ ] Shared workspaces
- [ ] Task notes and attachments
- [ ] Snooze notification feature
- [ ] Custom notification sound
- [ ] Task templates

---

## Author

| | |
| :--- | :--- |
| **Name** | Ankit Raj |
| **Education** | 1st Year B.Tech CSE at **Galgotias University** |
| **Focus** | Backend development, Cloud Functions, real-time systems |
| **YouTube** | [AQUAIMMORTAL](https://youtube.com/@AQUAIMMORTAL) |
| **GitHub** | [aquaimmortal7](https://github.com/aquaimmortal7) |

---

## Contact

**Ankit Raj** — [@AQUAIMMORTAL](https://youtube.com/@AQUAIMMORTAL)

**Project:** [github.com/aquaimmortal7/Task-Planner](https://github.com/aquaimmortal7/Task-Planner)

**Live demo:** [aquaimmortal7.github.io/Task-Planner/](https://aquaimmortal7.github.io/Task-Planner/)

[Report a Bug](https://github.com/aquaimmortal7/Task-Planner/issues) · [Request a Feature](https://github.com/aquaimmortal7/Task-Planner/discussions)

---

## Contributing

1. Fork the repository
2. Create your feature branch: `git checkout -b feature/AmazingFeature`
3. Commit: `git commit -m 'Add AmazingFeature'`
4. Push: `git push origin feature/AmazingFeature`
5. Open a Pull Request

---

## License

Licensed under the [MIT License](./LICENSE).
