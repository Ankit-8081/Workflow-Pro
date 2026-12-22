import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js';
import { getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword, onAuthStateChanged, signOut, updatePassword, reauthenticateWithCredential, EmailAuthProvider, GoogleAuthProvider, signInWithPopup } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js';
import { getDatabase, ref, set, get, onValue, remove, update } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-database.js';

const firebaseConfig = {
    apiKey: "AIzaSyA-mhIz79hzRvTbVZKeDPEfv2uv5jh-iSA",
    authDomain: "task-list-tracker-e80d4.firebaseapp.com",
    databaseURL: "https://task-list-tracker-e80d4-default-rtdb.asia-southeast1.firebasedatabase.app", 
    projectId: "task-list-tracker-e80d4",
    appId: "1:918246411240:web:3f448eb1d0a6fc3f4fb25d"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

let allTasks = [];
let currentView = 'today';
let currentCategory = 'all';
let aiSearchFilter = '';   // text search applied by AI across all views
let trendsMonthOffset = 0; // 0 = current month, -1 = last month, 1 = next month (not used)
let currentUserId = null;
let currentEditingTaskId = null;
let isLoginMode = true;
let missedNotifications = []; // Track missed notifications
let lastOnlineCheck = Date.now(); // Last time we checked for missed notifications
let weekOffset = 0; // Track which week to display (0 = current, -1 = last week, 1 = next week)
let barGraphWeekOffset = 0; // Track which week to display in bar graph

let userSettings = {
    dailySummaryEnabled: true,
    dailySummaryTime: '07:00',
    notify1Hour: true,
    notify10Min: true,
    weekStart: 0,
    defaultTaskTime: ''
};

// ── Shared streak calculator ─────────────────────────────────────────
// Returns the current consecutive streak of days where ALL tasks were completed.
// Days with no tasks are skipped (don't break the streak).
// Today is counted only if fully complete, otherwise skipped (day not over yet).
function calcStreak() {
    const todayStr = getTodayStr();

    // Build date → {total, done} map from all tasks
    const map = {};
    allTasks.forEach(t => {
        if (!t.date) return;
        if (!map[t.date]) map[t.date] = { total: 0, done: 0 };
        map[t.date].total++;
        if (t.completed) map[t.date].done++;
    });

    let streak = 0;
    const d = new Date();
    for (let i = 0; i < 365; i++) {
        const key = d.toLocaleDateString('en-CA');
        const day = map[key];

        if (day && day.total > 0) {
            if (day.done === day.total) {
                streak++;                          // perfect day — count it
            } else if (key !== todayStr) {
                break;                             // past day not 100% — streak ends
            }
            // today incomplete → skip, keep going back
        }
        // no tasks that day → skip (don't break streak)

        d.setDate(d.getDate() - 1);
    }
    return streak;
}

// =====================================================================
// NOTIFICATION SYSTEM
// =====================================================================
let notificationCheckInterval = null;
let scheduledNotifications = new Map(); // Store timeout IDs

// Request notification permission
window.requestNotificationPermission = async function() {
    try {
        const permission = await Notification.requestPermission();
        console.log('[Notification] Permission result:', permission);
        
        if (permission === 'granted') {
            console.log('Notification permission granted');
            dismissNotificationBanner();
            localStorage.setItem('notificationPermission', 'granted');
            
            // Subscribe to push notifications
            await subscribeToPushNotifications();
            
            // Show a test notification
            showNotification(
                '🎉 Notifications Enabled!', 
                'You will now receive reminders for your tasks',
                'test-notification'
            );
            
            scheduleAllTaskNotifications();
        } else {
            console.log('Notification permission denied');
            localStorage.setItem('notificationPermission', 'denied');
        }
    } catch (error) {
        console.error('Error requesting notification permission:', error);
    }
};

// Subscribe to push notifications for backend notifications
async function subscribeToPushNotifications() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        console.log('[Push] Push notifications not supported');
        return;
    }
    
    if (!currentUserId) {
        console.log('[Push] No user logged in, skipping subscription');
        return;
    }
    
    try {
        const registration = await navigator.serviceWorker.ready;
        
        // Check if already subscribed
        const existingSubscription = await registration.pushManager.getSubscription();
        if (existingSubscription) {
            console.log('[Push] Already subscribed, updating Firebase...');
            const subscriptionId = btoa(existingSubscription.endpoint).replace(/[^a-zA-Z0-9]/g, '');
            const subscriptionData = JSON.parse(JSON.stringify(existingSubscription));
            try {
                await set(ref(db, `users/${currentUserId}/pushSubscriptions/${subscriptionId}`), subscriptionData);
                console.log('[Push] ✅ Existing subscription saved to Firebase!');
            } catch (error) {
                console.error('[Push] ❌ Failed to save:', error);
            }
            return;
        }
        
        // Your public VAPID key
        const publicVapidKey = 'BBWQoWPP9JfvgGAwRRJ2LOiZ4OY2Ngex1piUh-Ocs9jo8IGkuxJ0NkER3s_wPqDTpU3n53zINRWEyWLrqxZuAXA';
        
        console.log('[Push] Creating new subscription...');
        
        // Subscribe to push notifications
        const subscription = await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(publicVapidKey)
        });
        
        console.log('[Push] ✅ Subscription created:', subscription);

        // Save subscription directly using already-imported Firebase
        const subscriptionId = btoa(subscription.endpoint).replace(/[^a-zA-Z0-9]/g, '');
        const subscriptionData = JSON.parse(JSON.stringify(subscription));
        try {
            await set(ref(db, `users/${currentUserId}/pushSubscriptions/${subscriptionId}`), subscriptionData);
            console.log('[Push] ✅ Subscription saved to Firebase!');
        } catch (error) {
            console.error('[Push] ❌ Failed to save:', error);
        }
        
    } catch (error) {
        console.error('[Push] Subscription failed:', error);
    }
}

// Helper function to convert VAPID key
function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - base64String.length % 4) % 4);
    const base64 = (base64String + padding).replace(/\-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
        outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
}

window.dismissNotificationBanner = function() {
    document.getElementById('notificationBanner').style.display = 'none';
    localStorage.setItem('notificationBannerDismissed', 'true');
};

// Check if we should show notification banner
function checkNotificationBanner() {
    const permission = Notification.permission;
    const dismissed = localStorage.getItem('notificationBannerDismissed');
    
    if (permission === 'default' && !dismissed) {
        setTimeout(() => {
            document.getElementById('notificationBanner').style.display = 'block';
        }, 3000); // Show after 3 seconds
    }
}

// Schedule notifications for a specific task
function scheduleTaskNotifications(task) {
    if (Notification.permission !== 'granted' || !task.date) return;
    
    // Clear existing notifications for this task
    clearTaskNotifications(task.id);
    
    const taskDate = new Date(task.date + 'T00:00:00');
    const now = new Date();
    const todayStr = getTodayStr();
    
    // Only schedule for today's tasks or future tasks
    if (task.date < todayStr || task.completed) return;
    
    const notifications = [];
    
    // Notifications fire relative to START time
    const notifTime = task.startTime || task.time; // backwards-compatible with old tasks
    if (notifTime) {
        const taskStartDT = new Date(task.date + 'T' + notifTime + ':00');
        const timeLabel   = (task.endTime)
            ? `${notifTime} – ${task.endTime}`
            : notifTime;

        // 1. 1 hour before start
        const oneHourBefore = new Date(taskStartDT.getTime() - 60 * 60 * 1000);
        if (oneHourBefore > now && userSettings.notify1Hour !== false) {
            notifications.push({
                time:  oneHourBefore,
                title: '⏰ Task Starting in 1 Hour',
                body:  `"${task.name}" starts at ${timeLabel}`,
                tag:   `1hour-${task.id}`
            });
        }

        // 2. 10 minutes before start
        const tenMinsBefore = new Date(taskStartDT.getTime() - 10 * 60 * 1000);
        if (tenMinsBefore > now && userSettings.notify10Min !== false) {
            notifications.push({
                time:  tenMinsBefore,
                title: '⚡ Task Starting in 10 Minutes',
                body:  `"${task.name}" starts at ${timeLabel}`,
                tag:   `10min-${task.id}`
            });
        }
    }
    
    // Schedule all notifications
    notifications.forEach(notif => {
        const delay = notif.time.getTime() - now.getTime();
        if (delay > 0) {
            const timeoutId = setTimeout(() => {
                showNotification(notif.title, notif.body, notif.tag);
            }, delay);
            
            // Store the timeout ID
            if (!scheduledNotifications.has(task.id)) {
                scheduledNotifications.set(task.id, []);
            }
            scheduledNotifications.get(task.id).push(timeoutId);
            
            console.log(`Scheduled notification for task "${task.name}" at ${notif.time.toLocaleString()}, delay: ${Math.round(delay/1000)}s`);
        }
    });
}

// Clear notifications for a specific task
function clearTaskNotifications(taskId) {
    if (scheduledNotifications.has(taskId)) {
        scheduledNotifications.get(taskId).forEach(timeoutId => clearTimeout(timeoutId));
        scheduledNotifications.delete(taskId);
    }
}

// Schedule notifications for all tasks
function scheduleAllTaskNotifications() {
    if (Notification.permission !== 'granted') return;
    
    // Clear all existing notifications
    scheduledNotifications.forEach(timeouts => {
        timeouts.forEach(id => clearTimeout(id));
    });
    scheduledNotifications.clear();
    
    // Check for missed notifications first
    checkMissedNotifications();
    
    // Schedule for all non-completed tasks
    allTasks.filter(t => !t.completed).forEach(task => {
        scheduleTaskNotifications(task);
    });

    // Schedule the 7am daily summary (frontend fallback)
    scheduleDailySummary();
}

// Schedule the 7am daily summary notification
let dailySummaryTimeoutId = null;
function scheduleDailySummary() {
    if (Notification.permission !== 'granted') return;
    if (userSettings && userSettings.dailySummaryEnabled === false) return;
    if (dailySummaryTimeoutId) { clearTimeout(dailySummaryTimeoutId); dailySummaryTimeoutId = null; }
    const now = new Date();
    const summary = new Date();
    const timeStr = (userSettings && userSettings.dailySummaryTime) || '07:00';
    const [sHour, sMin] = timeStr.split(':').map(Number);
    summary.setHours(sHour, sMin, 0, 0);
    if (now >= summary) summary.setDate(summary.getDate() + 1);
    const delay = summary.getTime() - now.getTime();
    dailySummaryTimeoutId = setTimeout(() => {
        const todayStr = getTodayStr();
        const todayTasks = allTasks.filter(t => !t.completed && t.date === todayStr);
        if (todayTasks.length > 0) {
            const lines = todayTasks
                .map(t => {
                    const _s = t.startTime || t.time;
                    const _e = t.endTime;
                    return _s ? `• ${t.name} at ${_s}${_e ? ' → ' + _e : ''}` : `• ${t.name}`;
                })
                .slice(0, 5).join('\n') +
                (todayTasks.length > 5 ? `\n…and ${todayTasks.length - 5} more` : '');
            showNotification(
                `🌅 Good Morning! ${todayTasks.length} task${todayTasks.length > 1 ? 's' : ''} today`,
                lines,
                'daily-summary'
            );
        }
        scheduleDailySummary(); // reschedule for next day
    }, delay);
    console.log(`Daily summary scheduled for ${summary.toLocaleString()}`);
}

// Check and fire notifications that should have already triggered
function checkMissedNotifications() {
    const now = new Date();
    const todayStr = getTodayStr();
    const newMissedNotifications = [];
    
    allTasks.filter(t => !t.completed && t.date === todayStr && (t.startTime || t.time)).forEach(task => {
        const notifTime   = task.startTime || task.time;
        const timeLabel   = task.endTime ? `${notifTime} – ${task.endTime}` : notifTime;
        const [h, m]      = notifTime.split(':').map(Number);
        const taskStartDT = new Date(); taskStartDT.setHours(h, m, 0, 0);

        const oneHourBefore = new Date(taskStartDT.getTime() - 60 * 60 * 1000);
        const tenMinsBefore = new Date(taskStartDT.getTime() - 10 * 60 * 1000);

        const timeSinceOneHour = now.getTime() - oneHourBefore.getTime();
        const timeSinceTenMins = now.getTime() - tenMinsBefore.getTime();

        // Missed 1-hour notification
        if (timeSinceOneHour > 0 && timeSinceOneHour < 70 * 60 * 1000 && now < taskStartDT) {
            if (!missedNotifications.find(m => m.taskId === task.id && m.type === '1h')) {
                console.log(`[Missed Notification] 1-hour notification for: ${task.name}`);
                newMissedNotifications.push({
                    taskId: task.id, taskName: task.name,
                    taskTime: timeLabel, type: '1h',
                    message: `"${task.name}" starts at ${timeLabel}`
                });
                showNotification('⏰ Missed: Task Starting Soon', `"${task.name}" starts at ${timeLabel}`, `missed-1h-${task.id}`);
            }
        }

        // Missed 10-minute notification
        if (timeSinceTenMins > 0 && timeSinceTenMins < 20 * 60 * 1000 && now < taskStartDT) {
            if (!missedNotifications.find(m => m.taskId === task.id && m.type === '10m')) {
                console.log(`[Missed Notification] 10-min notification for: ${task.name}`);
                newMissedNotifications.push({
                    taskId: task.id, taskName: task.name,
                    taskTime: timeLabel, type: '10m',
                    message: `"${task.name}" starts at ${timeLabel}`
                });
                showNotification('⚡ Missed: Task Starting Very Soon', `"${task.name}" starts at ${timeLabel}`, `missed-10m-${task.id}`);
            }
        }
    });
    
    // Add new missed notifications to the list
    if (newMissedNotifications.length > 0) {
        missedNotifications.push(...newMissedNotifications);
        updateMissedNotificationIcon();
    }
}

// Update missed notification icon
function updateMissedNotificationIcon() {
    const icon = document.getElementById('missedNotifIcon');
    const countBadge = document.getElementById('missedCount');
    
    if (missedNotifications.length > 0) {
        icon.classList.add('has-missed');
        countBadge.textContent = missedNotifications.length;
    } else {
        icon.classList.remove('has-missed');
        countBadge.textContent = '';
    }
}

// Show missed notifications modal
window.showMissedNotifications = function() {
    const modal = document.getElementById('missedModal');
    const content = document.getElementById('missedNotificationsContent');
    
    if (missedNotifications.length === 0) {
        content.innerHTML = '<p style="text-align: center; opacity: 0.7;">No missed notifications</p>';
    } else {
        content.innerHTML = missedNotifications.map(notif => `
            <div class="missed-task-item">
                <div class="missed-task-name">${esc(notif.taskName)}</div>
                <div class="missed-task-time">
                    ${notif.type === '1h' ? '⏰ 1-hour reminder' : '⚡ 10-minute reminder'} 
                    - Due at ${notif.taskTime}
                </div>
            </div>
        `).join('');
    }
    
    modal.classList.add('show');
};

// Close missed notifications modal
window.closeMissedModal = function() {
    document.getElementById('missedModal').classList.remove('show');
    // Clear missed notifications after viewing
    missedNotifications = [];
    updateMissedNotificationIcon();
};

// Show notification
async function showNotification(title, body, tag) {
    console.log(`[Notification] Attempting to show: ${title} - ${body}`);
    
    // ALWAYS show visual in-app notification
    showToast(title, body);
    
    // Also try system notification if permission granted
    if (Notification.permission === 'granted') {
        try {
            // Use Service Worker notification for mobile compatibility (shows in notification bar)
            if ('serviceWorker' in navigator && navigator.serviceWorker.ready) {
                const registration = await navigator.serviceWorker.ready;
                console.log('[Notification] Using Service Worker notification');
                
                await registration.showNotification(title, {
                    body: body,
                    icon: '/icon-192.png',
                    badge: '/icon-192.png',
                    tag: tag,
                    requireInteraction: false,
                    vibrate: [200, 100, 200],
                    silent: false,
                    data: {
                        url: window.location.href
                    }
                });
            } else {
                // Fallback to regular notification for desktop
                console.log('[Notification] Using regular notification');
                const notification = new Notification(title, {
                    body: body,
                    icon: '/icon-192.png',
                    badge: '/icon-192.png',
                    tag: tag,
                    requireInteraction: true,
                    vibrate: [200, 100, 200],
                    silent: false
                });
                
                // Auto-close after 30 seconds
                setTimeout(() => {
                    notification.close();
                }, 30000);
                
                // Click handler
                notification.onclick = function() {
                    window.focus();
                    this.close();
                };
            }
        } catch (error) {
            console.error('[Notification] System notification error:', error);
        }
    }
}

// Show visual toast notification
function showToast(title, body, type = 'info') {
    const toast = document.getElementById('toastNotification');
    const toastTitle = document.getElementById('toastTitle');
    const toastBody = document.getElementById('toastBody');
    
    // Set content
    toastTitle.textContent = title;
    toastBody.textContent = body;
    
    // Remove old type classes
    toast.classList.remove('warning', 'error', 'success', 'info');
    toast.classList.add(type);
    
    // Show toast
    toast.classList.add('show');
    
    // Play sound
    try {
        const audio = new Audio('data:audio/wav;base64,UklGRnoGAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQoGAACBhYqFbF1fdJivrJBhNjVgodDbq2EcBj+a2/LDciUFLIHO8tiJNwgZaLvt559NEAxQp+PwtmMcBjiR1/LMeSwFJHfH8N2QQAoUXrTp66hVFApGn+DyvmwhBTGH0fPTgjMGHm7A7+OZSA0PVqzn77BdGAk+ltryxnMkBSd+zPLaizsIGGS57OihUhELTKXh8bllHAU2kdb0z38qBSp6yu/glEIKElyx6+2nVRQKQ5zg8L1mIAU3jtPzzn0qBSx7yu7glEEKElux6u2mVRQKQpvf8L1mIAU3jtPzzn0qBSx7yu7glEEKElux6u2mVRQKQpvf8L1mIAU3jtPzzn0qBSx7yu7glEEKElux6u2mVRQKQpvf8L1mIAU3jtPzzn0qBSx7yu7glEEKElux6u2mVRQKQpvf8L1mIAU3jtPzzn0qBSx7yu7glEEK');
        audio.volume = 0.3;
        audio.play().catch(() => {});
    } catch (e) {}
    
    // Auto-hide after 10 seconds
    setTimeout(() => {
        hideToast();
    }, 10000);
}

window.hideToast = function() {
    document.getElementById('toastNotification').classList.remove('show');
};

// =====================================================================
// SERVICE WORKER REGISTRATION
// =====================================================================
if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js')
        .then(reg => {
            console.log('[SW] Registered:', reg);

            // ── Detect a new SW installing after a deploy ────────────
            reg.addEventListener('updatefound', () => {
                const newWorker = reg.installing;
                if (!newWorker) return;
                newWorker.addEventListener('statechange', () => {
                    // New SW is installed and waiting — old one still in control
                    if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                        showUpdateToast(newWorker);
                    }
                });
            });

            // Also catch a SW that was already waiting when the page loaded
            if (reg.waiting && navigator.serviceWorker.controller) {
                showUpdateToast(reg.waiting);
            }

            // Once the new SW takes control, reload to get fresh files
            let refreshing = false;
            navigator.serviceWorker.addEventListener('controllerchange', () => {
                if (!refreshing) { refreshing = true; window.location.reload(); }
            });

            // Listen for messages from service worker
            navigator.serviceWorker.addEventListener('message', event => {
                if (event.data && event.data.type === 'NOTIFICATION_CLICKED') {
                    window.focus();
                }
                // SW_UPDATED fires after activate — soft reload hint
                if (event.data && event.data.type === 'SW_UPDATED') {
                    console.log('[SW] Update applied');
                }
            });
        })
        .catch(err => console.error('Service Worker registration failed:', err));
}

// ── Update available toast ────────────────────────────────────────────
function showUpdateToast(worker) {
    // Build a dedicated update banner (separate from the task toast)
    let banner = document.getElementById('sw-update-banner');
    if (!banner) {
        banner = document.createElement('div');
        banner.id = 'sw-update-banner';
        banner.style.cssText = `
            position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%);
            background: linear-gradient(135deg, #27ae60, #2ecc71);
            color: white; padding: 14px 20px; border-radius: 14px;
            box-shadow: 0 8px 32px rgba(39,174,96,0.45);
            display: flex; align-items: center; gap: 14px;
            font-family: 'Poppins', sans-serif; font-size: 14px; font-weight: 600;
            z-index: 99999; max-width: 340px; width: calc(100vw - 48px);
            animation: swBannerIn 0.4s cubic-bezier(0.34,1.56,0.64,1) both;
        `;
        banner.innerHTML = `
            <span style="font-size:22px;">🚀</span>
            <div style="flex:1;line-height:1.35">
                <div>New update available!</div>
                <div style="font-size:11px;opacity:.85;font-weight:400">Tap Refresh to get the latest version.</div>
            </div>
            <button onclick="applyUpdate()" style="
                background:white; color:#27ae60; border:none;
                padding:8px 16px; border-radius:8px; font-family:'Poppins',sans-serif;
                font-size:13px; font-weight:700; cursor:pointer; white-space:nowrap;
                box-shadow:0 2px 8px rgba(0,0,0,0.15);">
                Refresh
            </button>
            <button onclick="this.parentElement.remove()" style="
                background:rgba(255,255,255,0.2); color:white; border:none;
                width:28px; height:28px; border-radius:50%; cursor:pointer;
                font-size:16px; display:flex; align-items:center; justify-content:center;
                flex-shrink:0; font-family:inherit;">
                ✕
            </button>
        `;

        // Add keyframe for the slide-up animation
        if (!document.getElementById('sw-banner-style')) {
            const style = document.createElement('style');
            style.id = 'sw-banner-style';
            style.textContent = `
                @keyframes swBannerIn {
                    from { opacity:0; transform:translateX(-50%) translateY(40px); }
                    to   { opacity:1; transform:translateX(-50%) translateY(0); }
                }
            `;
            document.head.appendChild(style);
        }

        document.body.appendChild(banner);
    }

    // Store reference to the waiting worker so Refresh can trigger it
    window._swWaitingWorker = worker;
}

window.applyUpdate = function() {
    const banner = document.getElementById('sw-update-banner');
    if (banner) banner.remove();
    if (window._swWaitingWorker) {
        window._swWaitingWorker.postMessage({ type: 'SKIP_WAITING' });
    }
};


// Check for missed notifications when app becomes visible again
document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Notification.permission === 'granted') {
        console.log('[App] App became visible, checking for missed notifications...');
        checkMissedNotifications();
    }
});

// Check for missed notifications when coming online
window.addEventListener('online', () => {
    console.log('[App] Device came online, checking for missed notifications...');
    if (Notification.permission === 'granted') {
        checkMissedNotifications();
        
        // Show toast if there are missed notifications
        if (missedNotifications.length > 0) {
            showToast(
                '📬 You Have Missed Notifications!',
                `${missedNotifications.length} task reminder(s) while you were offline. Click the 🔔 icon to view.`,
                'info'
            );
        }
    }
});

// =====================================================================
// PWA INSTALL PROMPT
// =====================================================================
let deferredPrompt;
window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    document.getElementById('install-btn').style.display = 'inline-block';
});

document.getElementById('install-btn').addEventListener('click', async () => {
    if (deferredPrompt) {
        deferredPrompt.prompt();
        const { outcome } = await deferredPrompt.userChoice;
        console.log(`User response: ${outcome}`);
        deferredPrompt = null;
        document.getElementById('install-btn').style.display = 'none';
    }
});

// =====================================================================
// ADD TASK ON ENTER KEY
// =====================================================================
document.addEventListener('DOMContentLoaded', () => {
    const taskNameInput      = document.getElementById('taskName');
    const taskDateInput      = document.getElementById('taskDate');
    const taskStartTimeInput = document.getElementById('taskStartTime');

    const addTaskOnEnter = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); addTask(); }
    };

    if (taskNameInput)      taskNameInput.addEventListener('keypress', addTaskOnEnter);
    if (taskDateInput)      taskDateInput.addEventListener('keypress', addTaskOnEnter);
    if (taskStartTimeInput) taskStartTimeInput.addEventListener('keypress', addTaskOnEnter);

    // AI image upload
    const aiImgBtn = document.getElementById('aiImgBtn');
    const aiImageInput = document.getElementById('aiImageInput');
    if (aiImgBtn && aiImageInput) {
        aiImgBtn.addEventListener('click', () => aiImageInput.click());
        aiImageInput.addEventListener('change', function() {
            const file = this.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = function(e) {
                const dataUrl = e.target.result;
                const base64 = dataUrl.split(',')[1];
                const mimeType = file.type || 'image/jpeg';
                aiPendingImage = { data: base64, mimeType };
                document.getElementById('aiImgThumb').src = dataUrl;
                document.getElementById('aiImgPreview').style.display = 'block';
                // Auto-focus textarea
                document.getElementById('aiInput').focus();
            };
            reader.readAsDataURL(file);
        });
    }

    // Summary time save button
    const summaryTimeEl = document.getElementById('summaryTimeInput');
    const summaryTimeSaveBtn = document.getElementById('summaryTimeSaveBtn');
    if (summaryTimeEl) {
        summaryTimeEl.addEventListener('change', function() {
            const saved = userSettings.dailySummaryTime || '07:00';
            console.log('[SummaryTime] changed to:', this.value, '| saved:', saved);
            if (summaryTimeSaveBtn) summaryTimeSaveBtn.style.display = this.value !== saved ? 'inline-block' : 'none';
        });
    }
    if (summaryTimeSaveBtn) {
        summaryTimeSaveBtn.addEventListener('click', function() {
            const val = document.getElementById('summaryTimeInput').value;
            saveSetting('dailySummaryTime', val);
            summaryTimeSaveBtn.style.display = 'none';
        });
    }

    const taskEndTimeInput = document.getElementById('taskEndTime');
    if (taskEndTimeInput)   taskEndTimeInput.addEventListener('keypress', addTaskOnEnter);

    initDualTime();
    initEditDualTime();
});

// =====================================================================
// SPLASH & THEME
// =====================================================================
setTimeout(() => {
    document.getElementById('splash-screen').classList.add('hidden');
}, 1500);

window.toggleTheme = function() {
    const current = document.body.getAttribute('data-theme');
    const newTheme = current === 'dark' ? 'light' : 'dark';
    document.body.setAttribute('data-theme', newTheme);
    localStorage.setItem('theme', newTheme);
    updateThemeButton(newTheme);
};

function updateThemeButton(theme) {
    const icon = document.getElementById('themeIcon');
    const text = document.getElementById('themeText');
    
    if (theme === 'dark') {
        icon.textContent = '☀️';
        text.textContent = 'Light';
    } else {
        icon.textContent = '🌙';
        text.textContent = 'Dark';
    }
}

const savedTheme = localStorage.getItem('theme');
if (savedTheme) {
    document.body.setAttribute('data-theme', savedTheme);
    updateThemeButton(savedTheme);
}

// =====================================================================
// AUTH
// =====================================================================
// Forgot password — looks up recovery email from DB, sends Firebase reset link
// Store forgot password state
let forgotPwUsername   = null;
let forgotPwOtp        = null; // code typed by the user; the server checks it

window.handleForgotPassword = async function() {
    const username = document.getElementById('username').value.trim();
    const msgEl    = document.getElementById('forgot-pw-msg');

    if (!username) {
        msgEl.style.display = 'block';
        msgEl.style.color   = 'var(--overdue)';
        msgEl.textContent   = 'Enter your username above first.';
        return;
    }

    msgEl.style.display = 'block';
    msgEl.style.color   = 'var(--text)';
    msgEl.textContent   = 'Looking up account…';

    try {
        // The server finds the verified recovery email and sends the OTP.
        await callFn('requestPasswordReset', { username: username.toLowerCase() }, false);
        forgotPwUsername = username;
        forgotPwOtp      = null;

        msgEl.style.color = 'var(--primary)';
        msgEl.textContent = '✅ If this account has a verified recovery email, an OTP was sent to it.';

        document.getElementById('forgotOtpSection').style.display = 'block';
        document.getElementById('forgotNewPassSection').style.display = 'none';
        document.getElementById('forgotOtpInput').value = '';
        document.getElementById('forgotOtpErr').textContent = '';

    } catch(e) {
        msgEl.style.color = 'var(--overdue)';
        msgEl.textContent = e.message || 'Something went wrong.';
    }
};

window.verifyForgotOTP = function() {
    const entered = document.getElementById('forgotOtpInput').value.trim();
    const errEl   = document.getElementById('forgotOtpErr');
    errEl.textContent = '';

    if (!/^\d{6}$/.test(entered)) { errEl.textContent = 'Enter the 6-digit OTP.'; return; }
    forgotPwOtp = entered; // checked by the server when the new password is saved

    // OTP correct — show new password fields
    document.getElementById('forgotOtpSection').style.display = 'none';
    document.getElementById('forgotNewPassSection').style.display = 'block';
    document.getElementById('forgotNewPass').value = '';
    document.getElementById('forgotConfirmPass').value = '';
    document.getElementById('forgotPassErr').textContent = '';
};

window.saveForgotNewPassword = async function() {
    const newPass  = document.getElementById('forgotNewPass').value;
    const confirm  = document.getElementById('forgotConfirmPass').value;
    const errEl    = document.getElementById('forgotPassErr');
    errEl.textContent = '';

    if (!newPass || !confirm) { errEl.textContent = 'Fill both fields.'; return; }
    if (newPass.length < 6)   { errEl.textContent = 'Password must be at least 6 characters.'; return; }
    if (newPass !== confirm)   { errEl.textContent = 'Passwords do not match.'; return; }

    const btn = document.querySelector('#forgotNewPassSection .btn-login');
    if (btn) { btn.textContent = 'Updating…'; btn.disabled = true; }

    try {
        await callFn('confirmPasswordReset',
            { username: forgotPwUsername.toLowerCase(), otp: forgotPwOtp, newPassword: newPass }, false);
        try {
            await signInWithEmailAndPassword(auth, `${forgotPwUsername}@workflowpro.app`, newPass);
        } catch {
            await signInWithEmailAndPassword(auth, `${forgotPwUsername}@missioncontrol.com`, newPass);
        }
        forgotPwOtp = null;
        forgotPwUsername = null;
    } catch(e) {
        // Most likely a wrong or expired OTP: send the user back to the OTP step.
        if (btn) { btn.textContent = 'Set New Password'; btn.disabled = false; }
        document.getElementById('forgotNewPassSection').style.display = 'none';
        document.getElementById('forgotOtpSection').style.display = 'block';
        document.getElementById('forgotOtpErr').textContent = e.message;
    }
};

window.togglePassword = () => {
    const p = document.getElementById('password'), b = document.getElementById('togglePassBtn');
    p.type = p.type === 'password' ? 'text' : 'password';
    b.innerText = p.type === 'password' ? 'Show' : 'Hide';
};

window.handleAuth = async () => {
    const u = document.getElementById('username').value, p = document.getElementById('password').value;
    try {
        if (isLoginMode) {
            // Try @workflowpro.app first (new users), fallback to @missioncontrol.com (old users)
            let loginCred;
            try {
                loginCred = await signInWithEmailAndPassword(auth, `${u}@workflowpro.app`, p);
            } catch(e1) {
                loginCred = await signInWithEmailAndPassword(auth, `${u}@missioncontrol.com`, p);
            }
        } else {
            const email = `${u}@workflowpro.app`;
            const cred = await createUserWithEmailAndPassword(auth, email, p);
            await set(ref(db, `users/${cred.user.uid}/settings/username`), u);
            // Show recovery email nudge after signup
            setTimeout(() => showVerifyPopup(), 800);
        }
    } catch (e) { document.getElementById('auth-error').innerText = e.message; }
};

window.toggleAuthMode = () => {
    isLoginMode = !isLoginMode;
    _syncAuthUI();
};

window.setAuthTab = (mode) => {
    isLoginMode = (mode === 'login');
    _syncAuthUI();
};

function _syncAuthUI() {
    const loginTab  = document.getElementById('tab-login');
    const signupTab = document.getElementById('tab-signup');
    const forgotEl  = document.getElementById('forgot-pw-text');

    // tabs
    if (loginTab)  loginTab.classList.toggle('active',  isLoginMode);
    if (signupTab) signupTab.classList.toggle('active', !isLoginMode);

    // title / button
    document.getElementById('auth-title').innerText = isLoginMode ? 'Welcome back' : 'Create Account';
    document.getElementById('authBtn').innerText     = isLoginMode ? 'Sign In →' : 'Create Account →';

    // forgot password only shown on login
    if (forgotEl) forgotEl.style.display = isLoginMode ? 'block' : 'none';

    // bottom toggle hint
    document.getElementById('toggle-text').innerHTML = isLoginMode
        ? `<span>New user?</span> <span class="auth-link" onclick="toggleAuthMode()">Create Account</span>`
        : `<span>Already have an account?</span> <span class="auth-link" onclick="toggleAuthMode()">Sign In</span>`;
}

// ── Google Sign-In ────────────────────────────────────────────────────────
window.authGoogle = async function() {
    const btn = document.getElementById('btn-google');
    const errEl = document.getElementById('auth-error');
    errEl.textContent = '';
    if (btn) { btn.disabled = true; btn.textContent = 'Opening Google sign-in…'; }

    try {
        const provider = new GoogleAuthProvider();
        await signInWithPopup(auth, provider);
        // onAuthStateChanged will handle the rest (show dashboard, load tasks)
    } catch(e) {
        if (e.code !== 'auth/popup-closed-by-user') {
            errEl.textContent = e.code === 'auth/operation-not-allowed'
                ? 'Google Sign-In is not enabled. Enable it in Firebase Console → Authentication → Sign-in Providers.'
                : (e.message || 'Google sign-in failed. Please try again.');
        }
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = `<svg width="18" height="18" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.6 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.1 7.9 3l5.7-5.7C34.2 6.5 29.4 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.2-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.6 16 19 13 24 13c3.1 0 5.8 1.1 7.9 3l5.7-5.7C34.2 6.5 29.4 4 24 4 16.3 4 9.7 8.4 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.3 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8H6.3C9.6 35.6 16.3 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.3-2.3 4.2-4.3 5.6l6.2 5.2C41.1 35.2 44 30 44 24c0-1.2-.1-2.4-.4-3.5z"/></svg> Continue with Google`;
        }
    }
};

// ── Animate login page: particles + scrolling word strip ──────────────────
(function initAuthAnimations() {
    // Particles
    const container = document.getElementById('auth-particles');
    if (container) {
        for (let i = 0; i < 18; i++) {
            const p = document.createElement('div');
            p.className = 'auth-particle';
            const size = Math.random() * 4 + 2;
            p.style.cssText = [
                `width:${size}px`, `height:${size}px`,
                `left:${Math.random()*100}%`,
                `bottom:${Math.random()*20}%`,
                `animation-duration:${8 + Math.random()*14}s`,
                `animation-delay:${Math.random()*10}s`,
                `opacity:0`
            ].join(';');
            container.appendChild(p);
        }
    }

    // Scrolling word strip
    const track = document.getElementById('auth-code-track');
    if (track) {
        const words = [
            { text: '📋 Plan',      color: '#2ecc71' },
            { text: '✅ Complete',  color: '#27ae60' },
            { text: '🔁 Repeat',   color: '#00e676' },
            { text: '⏰ Remind',   color: '#6ddb9a' },
            { text: '📊 Track',    color: '#2ecc71' },
            { text: '🎯 Focus',    color: '#27ae60' },
            { text: '🚀 Ship',     color: '#00e676' },
            { text: '✦ AI Goals', color: '#a78bfa' },
        ];
        // Double for seamless loop
        [...words, ...words].forEach(w => {
            const el = document.createElement('span');
            el.className = 'auth-code-word';
            el.style.color = w.color;
            el.textContent = w.text;
            track.appendChild(el);
        });
    }
})();

window.logout = () => signOut(auth);

// =====================================================================
// PROFILE PANEL
// =====================================================================
function openProfile() {
    const panel = document.getElementById('profilePanel');
    const overlay = document.getElementById('profileOverlay');
    panel.classList.add('open');
    overlay.classList.add('open');
    document.body.style.overflow = 'hidden';
    populateProfileUI();
}

function closeProfile() {
    document.getElementById('profilePanel').classList.remove('open');
    document.getElementById('profileOverlay').classList.remove('open');
    document.body.style.overflow = '';
}
window.openProfile = openProfile;
window.closeProfile = closeProfile;

function populateProfileUI() {
    const user = auth.currentUser;
    if (!user) return;

    // Avatar: first letter of username (email prefix)
    const username = user.email.replace('@workflowpro.app', '').replace('@missioncontrol.com', '');
    document.getElementById('profileAvatar').textContent = username.charAt(0).toUpperCase();
    document.getElementById('profileUsername').textContent = username;
    document.getElementById('profileEmailDisplay').textContent = user.email;
    document.getElementById('profileNavBtn').textContent = username.charAt(0).toUpperCase();

    // Header stats
    const total     = allTasks.length;
    const done      = allTasks.filter(t => t.completed).length;
    // Consecutive streak (same logic as trends graph)
    const today     = getTodayStr();
    const dateMap   = {};
    allTasks.forEach(t => {
        if (t.completed && t.completedAt && t.date) {
            if (!dateMap[t.date]) dateMap[t.date] = { total:0, done:0 };
            dateMap[t.date].total++;
            dateMap[t.date].done++;
        }
        if (!t.completed && t.date) {
            if (!dateMap[t.date]) dateMap[t.date] = { total:0, done:0 };
            dateMap[t.date].total++;
        }
    });
    const statTotal  = document.getElementById('profileStatTotal');
    const statDone   = document.getElementById('profileStatDone');
    const statStreak = document.getElementById('profileStatStreak');
    const streak     = calcStreak();
    if (statTotal)  statTotal.textContent  = total;
    if (statDone)   statDone.textContent   = done;
    if (statStreak) statStreak.textContent = streak + (streak === 1 ? ' day' : ' days');

    // Apply saved settings to UI
    document.getElementById('toggleDailySummary').checked = userSettings.dailySummaryEnabled !== false;
    const summaryInput = document.getElementById('summaryTimeInput');
    summaryInput.value = userSettings.dailySummaryTime || '07:00';
    summaryInput.dataset.original = userSettings.dailySummaryTime || '07:00';
    document.getElementById('toggle1Hour').checked = userSettings.notify1Hour !== false;
    document.getElementById('toggle10Min').checked = userSettings.notify10Min !== false;
    document.getElementById('toggleDarkMode').checked = document.body.getAttribute('data-theme') === 'dark';
    document.getElementById('weekStartSelect').value = userSettings.weekStart || 0;
    document.getElementById('defaultTaskTime').value = userSettings.defaultTaskTime || '';
    loadRecoveryEmailBadge();
}

function loadUserSettings() {
    if (!currentUserId) return;
    const settingsRef = ref(db, `users/${currentUserId}/settings`);
    onValue(settingsRef, (snap) => {
        if (snap.val()) {
            userSettings = { ...userSettings, ...snap.val() };
        }
        // Update profile nav avatar once loaded
        const user = auth.currentUser;
        if (user) {
            const username = user.email.replace('@workflowpro.app', '').replace('@missioncontrol.com', '');
            const btn = document.getElementById('profileNavBtn');
            if (btn) btn.textContent = username.charAt(0);
        }
        // Reschedule daily summary with loaded time
        if (typeof scheduleDailySummary === 'function') scheduleDailySummary();
        // Redraw bar graph day labels with correct week start
        updateBarGraphDayLabels();
        renderTasks();
        updateBarGraphWeekLabel();
        // Apply default task time
        if (userSettings.defaultTaskTime) {
            const tfStart = document.getElementById('taskStartTime');
            if (tfStart && !tfStart.value) tfStart.value = userSettings.defaultTaskTime;
            updateDualTimeState(
                document.getElementById('dualTimeWrap'),
                document.getElementById('taskStartTime'),
                document.getElementById('taskEndTime')
            );
        }
    }, { onlyOnce: false });
}

function onSummaryTimeChange(newVal) {
    const saved = userSettings.dailySummaryTime || '07:00';
    const btn = document.getElementById('summaryTimeSaveBtn');
    console.log('[SummaryTime] changed to:', newVal, '| saved:', saved);
    if (btn) {
        btn.style.display = newVal !== saved ? 'inline-block' : 'none';
    }
}

function saveSummaryTime() {
    const input = document.getElementById('summaryTimeInput');
    const val = input.value;
    saveSetting('dailySummaryTime', val);
    const btn = document.getElementById('summaryTimeSaveBtn');
    if (btn) btn.style.display = 'none';
}

function saveSetting(key, value) {
    if (!currentUserId) return;
    userSettings[key] = value;
    set(ref(db, `users/${currentUserId}/settings/${key}`), value);
    // Live-apply certain settings
    if (key === 'dailySummaryTime' || key === 'dailySummaryEnabled') {
        if (typeof scheduleDailySummary === 'function') scheduleDailySummary();
    }
    if (key === 'weekStart') {
        updateBarGraphDayLabels();
        renderTasks();
        updateBarGraphWeekLabel();
    }
    if (key === 'defaultTaskTime') {
        const _tf = document.getElementById('taskStartTime');
        if (_tf) _tf.value = value;
        updateDualTimeState(
            document.getElementById('dualTimeWrap'),
            document.getElementById('taskStartTime'),
            document.getElementById('taskEndTime')
        );
    }
}

function updateBarGraphDayLabels() {
    const weekStartDay = parseInt(userSettings.weekStart) || 0;
    const allDays = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    const orderedDays = [...allDays.slice(weekStartDay), ...allDays.slice(0, weekStartDay)];
    const labels = document.querySelectorAll('.chart-area .day-label');
    labels.forEach((el, i) => { el.textContent = orderedDays[i]; });
}
window.saveSetting = saveSetting;

function toggleSubform(id) {
    const form = document.getElementById(id);
    const isOpen = form.classList.contains('open');
    // Close all subforms first
    document.querySelectorAll('.profile-subform').forEach(f => f.classList.remove('open'));
    if (!isOpen) form.classList.add('open');
}
window.toggleSubform = toggleSubform;

async function saveNewPassword() {
    const current = document.getElementById('cpCurrentPass').value;
    const newP    = document.getElementById('cpNewPass').value;
    const confirm = document.getElementById('cpConfirmPass').value;
    const errEl   = document.getElementById('cpErr');
    const okEl    = document.getElementById('cpOk');
    errEl.style.display = 'none';
    okEl.style.display  = 'none';

    if (!current || !newP || !confirm) { errEl.textContent = 'Please fill all fields.'; errEl.style.display = 'block'; return; }
    if (newP.length < 6) { errEl.textContent = 'New password must be at least 6 characters.'; errEl.style.display = 'block'; return; }
    if (newP !== confirm) { errEl.textContent = 'Passwords do not match.'; errEl.style.display = 'block'; return; }

    try {
        const user = auth.currentUser;
        const credential = EmailAuthProvider.credential(user.email, current);
        await reauthenticateWithCredential(user, credential);
        await updatePassword(user, newP);
        okEl.style.display = 'block';
        document.getElementById('cpCurrentPass').value = '';
        document.getElementById('cpNewPass').value = '';
        document.getElementById('cpConfirmPass').value = '';
        setTimeout(() => { okEl.style.display = 'none'; document.getElementById('changePasswordForm').classList.remove('open'); }, 2500);
    } catch(e) {
        errEl.textContent = e.code === 'auth/wrong-password' ? 'Current password is incorrect.' : e.message;
        errEl.style.display = 'block';
    }
}
window.saveNewPassword = saveNewPassword;

function toggleThemeFromProfile(isDark) {
    const theme = isDark ? 'dark' : 'light';
    document.body.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
    updateThemeButton(theme);
}
window.toggleThemeFromProfile = toggleThemeFromProfile;

function confirmLogout() {
    if (confirm('Are you sure you want to logout?')) {
        closeProfile();
        signOut(auth);
    }
}
window.confirmLogout = confirmLogout;

// ── DELETE ACCOUNT via OTP ────────────────────────────────────────────────────
// OTP is generated + emailed CLIENT-SIDE (reuses existing EmailJS browser SDK).
// Only the SHA-256 hash is stored in Firebase. The Cloud Function only does
// hash-comparison + account deletion — no EmailJS key needed server-side.

const CF_BASE = 'https://asia-southeast1-task-list-tracker-e80d4.cloudfunctions.net';

// POST JSON to a Cloud Function. authed=true sends the signed-in user's ID token.
async function callFn(name, body, authed = true) {
    const headers = { 'Content-Type': 'application/json' };
    if (authed) headers.Authorization = `Bearer ${await auth.currentUser.getIdToken()}`;
    const r = await fetch(`${CF_BASE}/${name}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Request failed');
    return d;
}

// SHA-256 using Web Crypto API (available in all modern browsers)
async function sha256hex(str) {
    const buf  = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Resolve which real email address to send the OTP to
async function resolveDeleteEmail() {
    const user = auth.currentUser;
    const raw  = user.email || '';

    // Google / real-email users → use their email directly
    if (!raw.endsWith('@workflowpro.app') && !raw.endsWith('@missioncontrol.com')) {
        return { email: raw, name: user.displayName || raw.split('@')[0] };
    }

    // App-username users → must have a verified recovery email
    const snap = await get(ref(db, `users/${currentUserId}/recoveryEmail`));
    const rec  = snap.val();
    if (!rec || !rec.verified || !rec.email) {
        throw new Error('No verified recovery email found.\nPlease add one in Profile → Account first.');
    }
    return { email: rec.email, name: raw.replace(/@workflowpro\.app|@missioncontrol\.com/, '') };
}

// Core send logic (used by both first-send and resend)
async function _sendDeleteOtp() {
    const { email, name } = await resolveDeleteEmail();

    // Generate 6-digit OTP
    const otp     = newOtp();
    const hash    = await sha256hex(otp);
    const expiry  = Date.now() + 10 * 60 * 1000; // 10 min

    // Store ONLY the hash in Firebase — never the raw OTP
    await set(ref(db, `deleteOtpRequests/${currentUserId}`), { otpHash: hash, expiry });

    // Send OTP via the EmailJS browser SDK (already initialised at page top)
    const timeStr = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    await emailjs.send('service_bteypnw', 'template_gkikd99', {
        to_email: email,
        username: name,
        otp,
        time: timeStr
    });

    // Return masked email for display
    return email.replace(/^(.{2})(.+)(@.+)$/, (_, a, b, c) => a + '****' + c);
}

// Step 1 — user clicks "Delete Account"
async function confirmDeleteAccount() {
    const sure = confirm(
        '⚠️ Delete your account?\n\n' +
        'This CANNOT be undone. All your tasks and data will be permanently erased.\n\n' +
        'An OTP will be sent to your email to confirm.'
    );
    if (!sure) return;

    if (!auth.currentUser) { alert('Not signed in.'); return; }

    const deleteBtn = document.querySelector('.profile-danger-btn:last-child');
    if (deleteBtn) { deleteBtn.disabled = true; deleteBtn.textContent = 'Sending OTP…'; }

    try {
        const maskedEmail = await _sendDeleteOtp();

        // Show modal
        document.getElementById('deleteOtpEmail').textContent = maskedEmail;
        document.getElementById('deleteOtpInput').value       = '';
        document.getElementById('deleteOtpErr').textContent   = '';
        document.getElementById('btnDeleteConfirm').disabled  = false;
        document.getElementById('deleteOtpModal').classList.add('show');
        setTimeout(() => document.getElementById('deleteOtpInput').focus(), 120);

    } catch(e) {
        alert('Error: ' + e.message);
    } finally {
        if (deleteBtn) { deleteBtn.disabled = false; deleteBtn.textContent = '🗑️ Delete Account'; }
    }
}
window.confirmDeleteAccount = confirmDeleteAccount;

// Step 2 — user submits the OTP → Cloud Function verifies hash + deletes account
window.submitDeleteOtp = async function() {
    const otp   = document.getElementById('deleteOtpInput').value.trim();
    const errEl = document.getElementById('deleteOtpErr');
    const btn   = document.getElementById('btnDeleteConfirm');

    errEl.textContent = '';
    if (!otp || otp.length !== 6) { errEl.textContent = 'Enter the 6-digit OTP.'; return; }

    const user = auth.currentUser;
    if (!user) { errEl.textContent = 'Session expired. Please sign in again.'; return; }

    btn.disabled    = true;
    btn.textContent = 'Deleting…';

    try {
        const idToken = await user.getIdToken();
        const resp    = await fetch(`${CF_BASE}/verifyDeleteOtp`, {
            method:  'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${idToken}` },
            body:    JSON.stringify({ otp })
        });
        const data = await resp.json();

        if (!resp.ok) {
            errEl.textContent = data.error || 'Incorrect OTP. Please try again.';
            btn.disabled    = false;
            btn.textContent = 'Delete Forever';
            return;
        }

        // Server deleted everything — sign out locally
        closeDeleteOtpModal();
        await signOut(auth);
        alert('Your account has been permanently deleted.');

    } catch(e) {
        errEl.textContent = 'Network error: ' + e.message;
        btn.disabled    = false;
        btn.textContent = 'Delete Forever';
    }
};

// Resend — regenerates OTP, stores new hash, resends email
window.resendDeleteOtp = async function() {
    const link = document.getElementById('deleteResendLink');
    const err  = document.getElementById('deleteOtpErr');
    link.style.pointerEvents = 'none';
    link.textContent         = 'Sending…';
    err.textContent          = '';

    try {
        const maskedEmail = await _sendDeleteOtp();
        document.getElementById('deleteOtpEmail').textContent = maskedEmail;
        document.getElementById('deleteOtpInput').value       = '';
        err.style.color = 'var(--primary)';
        err.textContent = '✅ New OTP sent to ' + maskedEmail;
        setTimeout(() => { err.textContent = ''; err.style.color = 'var(--overdue)'; }, 4000);
    } catch(e) {
        err.textContent = 'Error: ' + e.message;
    } finally {
        link.style.pointerEvents = '';
        link.textContent         = 'Resend OTP';
    }
};

window.closeDeleteOtpModal = function() {
    document.getElementById('deleteOtpModal').classList.remove('show');
    document.getElementById('deleteOtpInput').value     = '';
    document.getElementById('deleteOtpErr').textContent = '';
};

onAuthStateChanged(auth, (user) => {
    if (user) {
        currentUserId = user.uid;
        document.getElementById('auth-screen').style.display = 'none';
        document.getElementById('app-dashboard').style.display = 'block';
        
        // Set minimum date to today
        document.getElementById('taskDate').min = getTodayStr();
        
        loadTasks();
        loadUserSettings();
        checkNotificationBanner();
        setTimeout(() => loadRecoveryEmailBadge(), 1000);
        // Show AI fab now that user is logged in
        document.getElementById('aiFab').classList.add('visible');
        
        // Auto-subscribe to push notifications if permission already granted
        if (Notification.permission === 'granted') {
            subscribeToPushNotifications().catch(err => {
                console.error('[Push] Auto-subscribe failed:', err);
            });
        }
    } else {
        currentUserId = null;
        document.getElementById('auth-screen').style.display = 'flex';
        document.getElementById('app-dashboard').style.display = 'none';
        document.getElementById('aiFab').classList.remove('visible');
        allTasks = [];
    }
});

// =====================================================================
// TASKS
// =====================================================================
function getTodayStr() {
    return new Date().toLocaleDateString('en-CA');
}

function loadTasks() {
    if (!currentUserId) return;
    
    const tasksRef = ref(db, `users/${currentUserId}/tasks`);
    onValue(tasksRef, (snapshot) => {
        const previousTasks = [...allTasks];
        allTasks = [];
        snapshot.forEach((child) => {
            allTasks.push({ id: child.key, ...child.val() });
        });
        
        // Only do full re-render if tasks were added/deleted, or if switching views
        const tasksCountChanged = previousTasks.length !== allTasks.length;
        
        if (tasksCountChanged || previousTasks.length === 0) {
            if (currentView === 'week') {
                renderWeeklyDashboard();
            } else if (currentView === 'completed') {
                renderCompletedPage();
            } else {
                renderTasks();
            }
            renderTrendsGraph();
        } else {
            if (currentView === 'week') {
                updateWeeklyDashboardProgress();
            } else if (currentView === 'completed') {
                renderCompletedPage();
            } else {
                renderTasks();
            }
            renderTrendsGraph();
        }
        
        console.log(`[Tasks] Loaded ${allTasks.length} tasks, scheduling notifications...`);
        scheduleAllTaskNotifications(); // Reschedule notifications when tasks change
    });
}

// =====================================================================
// SMART TWO-STAGE TIME PICKER
// =====================================================================
// DUAL TIME WIDGET  (__:__ → __:__)
// =====================================================================
function initDualTime() {
    const startEl = document.getElementById('taskStartTime');
    const endEl   = document.getElementById('taskEndTime');
    const wrap    = document.getElementById('dualTimeWrap');
    if (!startEl || !endEl) return;

    // When start is picked, set end's min and auto-focus end
    startEl.addEventListener('change', function() {
        const v = this.value;
        endEl.min = v || '';
        // If end is set but now invalid, clear it
        if (endEl.value && endEl.value <= v) endEl.value = '';
        updateDualTimeState(wrap, startEl, endEl);
        if (v) {
            try { endEl.showPicker(); } catch(e) { endEl.focus(); }
        }
    });

    endEl.addEventListener('change', function() {
        const v = this.value;
        if (v && startEl.value && v <= startEl.value) {
            this.value = '';  // reject invalid
        }
        updateDualTimeState(wrap, startEl, endEl);
    });
}

function initEditDualTime() {
    const startEl = document.getElementById('editTaskStartTime');
    const endEl   = document.getElementById('editTaskEndTime');
    const wrap    = document.getElementById('editDualTimeWrap');
    if (!startEl || !endEl) return;

    startEl.addEventListener('change', function() {
        const v = this.value;
        endEl.min = v || '';
        if (endEl.value && endEl.value <= v) endEl.value = '';
        updateDualTimeState(wrap, startEl, endEl);
        if (v) {
            try { endEl.showPicker(); } catch(e) { endEl.focus(); }
        }
    });

    endEl.addEventListener('change', function() {
        if (this.value && startEl.value && this.value <= startEl.value) {
            this.value = '';
        }
        updateDualTimeState(wrap, startEl, endEl);
    });
}

function updateDualTimeState(wrap, startEl, endEl) {
    if (!wrap) return;
    const hasVal = startEl.value || endEl.value;
    wrap.classList.toggle('has-value', !!hasVal);
}

window.clearDualTime = function() {
    const startEl = document.getElementById('taskStartTime');
    const endEl   = document.getElementById('taskEndTime');
    const wrap    = document.getElementById('dualTimeWrap');
    if (startEl) { startEl.value = ''; startEl.min = ''; }
    if (endEl)   { endEl.value = '';   endEl.min = '';   }
    if (wrap)    wrap.classList.remove('has-value');
};

window.clearEditDualTime = function() {
    const startEl = document.getElementById('editTaskStartTime');
    const endEl   = document.getElementById('editTaskEndTime');
    const wrap    = document.getElementById('editDualTimeWrap');
    if (startEl) { startEl.value = ''; startEl.min = ''; }
    if (endEl)   { endEl.value = '';   endEl.min = '';   }
    if (wrap)    wrap.classList.remove('has-value');
};

window.addTask = function() {
    const name      = document.getElementById('taskName').value.trim();
    const date      = document.getElementById('taskDate').value;
    const startTime = document.getElementById('taskStartTime').value;
    const endTime   = document.getElementById('taskEndTime').value;
    const cat       = document.getElementById('taskCat').value;
    const recur     = document.getElementById('taskRecur').value;

    if (!name || !date) { alert('Please enter task name and date'); return; }
    if (startTime && endTime && endTime <= startTime) {
        alert('End time must be after start time'); return;
    }

    const taskId = Date.now().toString();
    const taskData = {
        name, date, cat,
        startTime: startTime || null,
        endTime:   endTime   || null,
        recur:     recur     || null,
        completed: false, completedAt: null
    };

    set(ref(db, `users/${currentUserId}/tasks/${taskId}`), taskData);

    document.getElementById('taskName').value = '';
    document.getElementById('taskRecur').value = '';
    clearDualTime();
};

// ─── Recurrence helper ──────────────────────────────────────────────────────
function getNextRecurDate(dateStr, recur) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d); // local date — no UTC shift
    if (recur === 'daily')   dt.setDate(dt.getDate() + 1);
    if (recur === 'weekly')  dt.setDate(dt.getDate() + 7);
    if (recur === 'monthly') dt.setMonth(dt.getMonth() + 1);
    // Use local date parts to avoid UTC timezone shifting the date
    const ny = dt.getFullYear();
    const nm = String(dt.getMonth() + 1).padStart(2, '0');
    const nd = String(dt.getDate()).padStart(2, '0');
    return `${ny}-${nm}-${nd}`;
}

window.toggleTask = function(id) {
    const task = allTasks.find(t => t.id === id);
    if (!task) return;
    
    const newState = !task.completed;
    const updates = {
        completed: newState,
        completedAt: newState ? Date.now() : null  // Save as timestamp number (milliseconds)
    };
    
    update(ref(db, `users/${currentUserId}/tasks/${id}`), updates);
    
    // Clear notifications if task is completed
    if (newState) {
        clearTaskNotifications(id);

        // ── Spawn next occurrence for recurring tasks ──
        if (task.recur) {
            const nextDate  = getNextRecurDate(task.date, task.recur);
            const nextId    = Date.now().toString();
            const nextTask  = {
                name:      task.name,
                date:      nextDate,
                cat:       task.cat,
                recur:     task.recur,
                startTime: task.startTime || null,
                endTime:   task.endTime   || null,
                completed: false,
                completedAt: null
            };
            set(ref(db, `users/${currentUserId}/tasks/${nextId}`), nextTask);
        }
    }
    
    // If on completed page, refresh it
    if (currentView === 'completed') {
        setTimeout(() => renderCompletedPage(), 200);
    }
};

window.deleteTask = function(id) {
    if (confirm('Delete this task?')) {
        remove(ref(db, `users/${currentUserId}/tasks/${id}`));
        clearTaskNotifications(id);
        if (currentView === 'completed') {
            setTimeout(() => renderCompletedPage(), 300);
        }
    }
};

// =====================================================================
// EDIT MODAL
// =====================================================================
window.editTask = function(id) {
    const task = allTasks.find(t => t.id === id);
    if (!task) return;
    
    currentEditingTaskId = id;
    document.getElementById('editTaskName').value = task.name;
    document.getElementById('editTaskDate').value = task.date;
    document.getElementById('editTaskStartTime').value = task.startTime || task.time || '';
    document.getElementById('editTaskEndTime').value   = task.endTime || '';
    document.getElementById('editTaskCat').value   = task.cat;
    document.getElementById('editTaskRecur').value  = task.recur || '';
    
    // Set minimum date to today (prevent editing to past dates)
    document.getElementById('editTaskDate').min = getTodayStr();
    
    document.getElementById('editModal').classList.add('show');
};

window.closeEditModal = function() {
    document.getElementById('editModal').classList.remove('show');
    currentEditingTaskId = null;
};

window.saveEditedTask = function(event) {
    event.preventDefault();
    
    if (!currentEditingTaskId) return;
    
    const name      = document.getElementById('editTaskName').value.trim();
    const date      = document.getElementById('editTaskDate').value;
    const startTime = document.getElementById('editTaskStartTime').value;
    const endTime   = document.getElementById('editTaskEndTime').value;
    const cat       = document.getElementById('editTaskCat').value;
    const recur     = document.getElementById('editTaskRecur').value;

    if (!name || !date) { alert('Please enter task name and date'); return; }
    if (startTime && endTime && endTime <= startTime) {
        alert('End time must be after start time'); return;
    }

    // Find original task to check if time changed
    const origTask = allTasks.find(t => t.id === currentEditingTaskId);
    const timeChanged = origTask && (origTask.startTime !== (startTime || null));

    const updates = {
        name, date, cat,
        startTime: startTime || null,
        endTime:   endTime   || null,
        recur:     recur     || null,
        // Clear notifSent flags if time changed so reminders fire again
        notifSent: timeChanged ? null : (origTask?.notifSent || null)
    };
    
    update(ref(db, `users/${currentUserId}/tasks/${currentEditingTaskId}`), updates);
    closeEditModal();
};

window.closeModalOnEditOverlay = function(event) {
    if (event.target.id === 'editModal') {
        closeEditModal();
    }
};

// =====================================================================
// VIEW & FILTER
// =====================================================================
// Change week for week view navigation
window.changeWeek = function(direction) {
    weekOffset += direction;
    renderWeeklyDashboard();
};

window.switchView = function(view) {
    currentView = view;
    document.querySelectorAll('.view-btn').forEach(btn => btn.classList.remove('active'));
    document.getElementById('view-' + view)?.classList.add('active');

    const weeklyDashboard     = document.getElementById('weeklyDashboard');
    const kanbanBoard         = document.getElementById('kanbanBoard');
    const completedPage       = document.getElementById('completedPage');
    const analyticsContainer  = document.querySelector('.analytics-container');
    const trendsContainer     = document.querySelector('.trends-container');
    const categoryBar         = document.querySelector('.category-bar');
    const inputBar            = document.querySelector('.input-bar');

    // hide everything first
    weeklyDashboard.style.display    = 'none';
    kanbanBoard.style.display        = 'none';
    completedPage.style.display      = 'none';
    analyticsContainer.style.display = 'none';
    trendsContainer.style.display    = 'none';
    categoryBar.style.display        = 'none';
    inputBar.style.display           = 'none';

    if (view === 'week') {
        weekOffset = 0;
        weeklyDashboard.style.display = 'grid';
        renderWeeklyDashboard();
    } else if (view === 'completed') {
        completedPage.style.display = 'block';
        renderCompletedPage();
    } else {
        kanbanBoard.style.display        = 'grid';
        analyticsContainer.style.display = 'block';
        trendsContainer.style.display    = 'block';
        categoryBar.style.display        = 'flex';
        inputBar.style.display           = 'grid';
        renderTasks();
        renderTrendsGraph();
    }
};

// =====================================================================
// COMPLETED PAGE — render
// =====================================================================
let cpFilterCat = 'all';

window.renderCompletedPage = function() {
    const searchVal   = (document.getElementById('cpSearch')?.value || '').toLowerCase().trim();
    const dateFrom    = document.getElementById('cpDateFrom')?.value || '';
    const dateTo      = document.getElementById('cpDateTo')?.value || '';
    const contentEl   = document.getElementById('cpContent');
    const emptyEl     = document.getElementById('cpEmpty');
    const subtitleEl  = document.getElementById('cpSubtitle');
    const statsEl     = document.getElementById('cpStatsRow');
    const filterBarEl = document.getElementById('cpFilterBar');
    const clearBtn    = document.getElementById('cpDateClearBtn');

    // show/hide date clear button
    if (clearBtn) clearBtn.classList.toggle('visible', !!(dateFrom || dateTo));

    const allCompleted = allTasks.filter(t => t.completed && t.completedAt);

    // ── Stats (always off the full set) ──────────────────────────────
    const total     = allCompleted.length;
    const today     = getTodayStr();
    const todayDone = allCompleted.filter(t => {
        const d = new Date(t.completedAt);
        return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}` === today;
    }).length;
    const cats = ['work','home','personal','urgent'];
    const mostCat = cats.reduce((a,b) =>
        allCompleted.filter(t=>t.cat===a).length >= allCompleted.filter(t=>t.cat===b).length ? a : b, 'work');
    const uniqueDays = new Set(allCompleted.map(t => {
        const d = new Date(t.completedAt);
        return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    })).size;

    statsEl.innerHTML = `
        <div class="cp-stat"><div class="cp-stat-icon">✅</div><div class="cp-stat-value">${total}</div><div class="cp-stat-label">Total Done</div></div>
        <div class="cp-stat"><div class="cp-stat-icon">🔥</div><div class="cp-stat-value">${todayDone}</div><div class="cp-stat-label">Today</div></div>
        <div class="cp-stat"><div class="cp-stat-icon">📅</div><div class="cp-stat-value">${uniqueDays}</div><div class="cp-stat-label">Active Days</div></div>
        <div class="cp-stat"><div class="cp-stat-icon">🏆</div><div class="cp-stat-value">${total > 0 ? mostCat.charAt(0).toUpperCase()+mostCat.slice(1) : '—'}</div><div class="cp-stat-label">Top Category</div></div>
    `;

    // ── Category filter bar — use data-cat to avoid quote issues ────
    const catColors = { all:'var(--primary)', work:'#0984e3', home:'#6c5ce7', personal:'#00b894', urgent:'#d63031' };
    filterBarEl.innerHTML = ['all','work','home','personal','urgent'].map(c => {
        const count   = c === 'all' ? allCompleted.length : allCompleted.filter(t => t.cat === c).length;
        const isActive = cpFilterCat === c;
        const activeStyle = isActive ? `background:${catColors[c]};border-color:${catColors[c]};color:#fff;` : '';
        return `<button class="cp-filter-btn${isActive ? ' active' : ''}" data-cat="${c}" style="${activeStyle}">
            ${c.charAt(0).toUpperCase()+c.slice(1)} <span style="opacity:.7">(${count})</span>
        </button>`;
    }).join('');

    // Single delegated listener — remove old one first to avoid stacking
    filterBarEl.onclick = function(e) {
        const btn = e.target.closest('[data-cat]');
        if (!btn) return;
        cpFilterCat = btn.dataset.cat;
        renderCompletedPage();
    };

    // ── Apply filters ────────────────────────────────────────────────
    let filtered = allCompleted;

    if (cpFilterCat !== 'all') {
        filtered = filtered.filter(t => t.cat === cpFilterCat);
    }
    if (dateFrom) {
        filtered = filtered.filter(t => t.date && t.date >= dateFrom);
    }
    if (dateTo) {
        filtered = filtered.filter(t => t.date && t.date <= dateTo);
    }
    if (searchVal) {
        filtered = filtered.filter(t => t.name.toLowerCase().includes(searchVal));
    }

    subtitleEl.textContent = `${filtered.length} of ${total} task${total !== 1 ? 's' : ''} completed`;

    if (filtered.length === 0) {
        contentEl.innerHTML = '';
        emptyEl.style.display = 'block';
        return;
    }
    emptyEl.style.display = 'none';

    // ── Group by task date ────────────────────────────────────────────
    const grouped = {};
    filtered.forEach(t => {
        const key = t.date || 'Unknown';
        if (!grouped[key]) grouped[key] = [];
        grouped[key].push(t);
    });
    const sortedKeys = Object.keys(grouped).sort((a,b) => b.localeCompare(a));

    const catBg    = { work:'rgba(9,132,227,.12)', home:'rgba(108,92,231,.12)', personal:'rgba(0,184,148,.12)', urgent:'rgba(214,48,49,.12)' };
    const catColor = { work:'#0984e3', home:'#6c5ce7', personal:'#00b894', urgent:'#d63031' };
    const yesterday = (() => { const d = new Date(); d.setDate(d.getDate()-1); return d.toISOString().slice(0,10); })();

    let html = '';
    sortedKeys.forEach(dateKey => {
        const dateObj = new Date(dateKey + 'T00:00:00');
        const label   = dateKey === today     ? '🟢 Today'
                      : dateKey === yesterday ? '🟡 Yesterday'
                      : dateObj.toLocaleDateString('en-US', { weekday:'long', month:'short', day:'numeric', year:'numeric' });

        const tasks = grouped[dateKey];
        html += `<div class="cp-group">
            <div class="cp-group-header">
                <span class="cp-group-date">${label}</span>
                <span class="cp-group-badge">${tasks.length} task${tasks.length!==1?'s':''}</span>
                <span class="cp-group-line"></span>
            </div>`;

        tasks.forEach(t => {
            const compDate = new Date(t.completedAt);
            const compTime = compDate.toLocaleTimeString('en-US', { hour:'numeric', minute:'2-digit', hour12:true });
            const compDay  = compDate.toISOString().slice(0,10);
            const lateNote = compDay !== t.date
                ? `<span class="cp-task-time">✓ Done on ${new Date(compDay+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'})} at ${compTime}</span>`
                : `<span class="cp-task-time">✓ ${compTime}</span>`;
            const timeStr  = t.startTime ? `<span class="cp-task-time">⏰ ${t.startTime}${t.endTime?' → '+t.endTime:''}</span>` : '';
            const recurStr = t.recur ? `<span class="cp-task-time">🔁 ${t.recur}</span>` : '';
            const col      = catColor[t.cat] || 'var(--primary)';

            html += `<div class="cp-task" style="border-left-color:${col}">
                <input type="checkbox" class="cp-task-check" checked onchange="toggleTask('${t.id}')" title="Untick to mark incomplete">
                <div class="cp-task-body">
                    <div class="cp-task-name">${esc(t.name)}</div>
                    <div class="cp-task-meta">
                        <span class="cp-task-cat" style="background:${catBg[t.cat]||'rgba(39,174,96,.12)'};color:${col}">${esc(t.cat)}</span>
                        ${lateNote}${timeStr}${recurStr}
                    </div>
                </div>
                <div class="cp-task-actions">
                    <button class="btn-icon" onclick="editTask('${t.id}')" title="Edit">✏️</button>
                    <button class="btn-icon" onclick="deleteTask('${t.id}')" title="Delete">🗑️</button>
                </div>
            </div>`;
        });
        html += '</div>';
    });

    contentEl.innerHTML = html;
};

window.clearCpDateRange = function() {
    const from = document.getElementById('cpDateFrom');
    const to   = document.getElementById('cpDateTo');
    if (from) from.value = '';
    if (to)   to.value   = '';
    renderCompletedPage();
};

window.filterCategory = function(cat) {
    currentCategory = cat;
    // Clear any AI search filter when user manually picks a category
    if (aiSearchFilter) {
        aiSearchFilter = '';
        const banner = document.getElementById('ai-filter-banner');
        if (banner) banner.remove();
    }
    document.querySelectorAll('.cat-tab').forEach(tab => tab.classList.remove('active'));
    event.target.classList.add('active');
    
    if (currentView === 'week') {
        renderWeeklyDashboard();
    } else {
        renderTasks();
    }
    renderTrendsGraph();
};

// Navigate bar graph weeks
window.navigateBarGraphWeek = function(direction) {
    barGraphWeekOffset += direction;
    renderTasks();
    updateBarGraphWeekLabel();
};

// Jump to current week (today)
window.goToTodayWeek = function() {
    barGraphWeekOffset = 0;  // Reset to current week
    renderTasks();
    updateBarGraphWeekLabel();
};

// Navigate trends graph month
window.navigateTrendsMonth = function(direction) {
    trendsMonthOffset += direction;
    renderTrendsGraph();
};

// Jump to current month
window.goToCurrentMonth = function() {
    trendsMonthOffset = 0;  // Reset to current month
    renderTrendsGraph();
};

// Update bar graph week label
function updateBarGraphWeekLabel() {
    const today = new Date();
    const weekStartDay = parseInt(userSettings.weekStart) || 0;
    const weekStart = new Date(today);
    const diff = (today.getDay() - weekStartDay + 7) % 7;
    weekStart.setDate(today.getDate() - diff + (barGraphWeekOffset * 7));
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekStart.getDate() + 6);
    
    const formatDate = (date) => {
        const month = date.toLocaleDateString('en-US', { month: 'short' });
        const day = date.getDate();
        return `${month} ${day}`;
    };
    
    let weekLabel = '';
    if (barGraphWeekOffset === 0) {
        weekLabel = 'This Week';
    } else if (barGraphWeekOffset === -1) {
        weekLabel = 'Last Week';
    } else if (barGraphWeekOffset < -1) {
        weekLabel = `${Math.abs(barGraphWeekOffset)} Weeks Ago`;
    } else if (barGraphWeekOffset === 1) {
        weekLabel = 'Next Week';
    } else {
        weekLabel = `${barGraphWeekOffset} Weeks Ahead`;
    }
    
    const dateRange = `${formatDate(weekStart)} - ${formatDate(weekEnd)}`;
    const weekRangeEl = document.getElementById('barGraphWeekRange');
    if (weekRangeEl) {
        weekRangeEl.textContent = `${weekLabel} (${dateRange})`;
    }
    
    // Show/hide Today button based on whether we're on current week
    const todayBtn = document.querySelector('.today-btn');
    if (todayBtn) {
        if (barGraphWeekOffset === 0) {
            todayBtn.style.display = 'none';  // Hide when on current week
        } else {
            todayBtn.style.display = 'inline-block';  // Show when navigated away
        }
    }
}

// =====================================================================
// RENDER
// =====================================================================
// =====================================================================
// WEEKLY VISUAL DASHBOARD
// =====================================================================
function updateWeeklyDashboardProgress() {
    // Update progress circles and stats without full re-render
    const today = new Date();
    const weekStartDay = parseInt(userSettings.weekStart) || 0;
    const startOfWeek = new Date(today);
    const diffW = (today.getDay() - weekStartDay + 7) % 7;
    startOfWeek.setDate(today.getDate() - diffW);
    
    const cards = document.querySelectorAll('.day-card');
    
    for (let i = 0; i < 7; i++) {
        const currentDay = new Date(startOfWeek);
        currentDay.setDate(startOfWeek.getDate() + i);
        const dateStr = currentDay.toLocaleDateString('en-CA');
        
        const dayTasks = allTasks.filter(t => t.date === dateStr);
        const filteredTasks = currentCategory === 'all' 
            ? dayTasks 
            : dayTasks.filter(t => t.cat === currentCategory);
        
        const totalTasks = filteredTasks.length;
        const completedTasks = filteredTasks.filter(t => t.completed).length;
        const percentage = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;
        
        if (cards[i]) {
            // Update progress circle smoothly
            const progressCircle = cards[i].querySelector('.day-progress-fill');
            const progressText = cards[i].querySelector('.day-progress-text');
            const targetOffset = 326.7 - (percentage / 100 * 326.7);
            
            if (progressCircle) {
                progressCircle.style.strokeDashoffset = targetOffset;
            }
            if (progressText) {
                progressText.textContent = percentage + '%';
            }
            
            // Update stats
            const statValues = cards[i].querySelectorAll('.day-stat-value');
            if (statValues[0]) statValues[0].textContent = totalTasks;
            if (statValues[1]) statValues[1].textContent = completedTasks;
            
            // Update task list checkboxes
            const taskItems = cards[i].querySelectorAll('.day-task-item');
            filteredTasks.forEach((task, idx) => {
                if (taskItems[idx]) {
                    const checkbox = taskItems[idx].querySelector('input[type="checkbox"]');
                    if (checkbox) {
                        checkbox.checked = task.completed;
                    }
                    if (task.completed) {
                        taskItems[idx].classList.add('completed');
                    } else {
                        taskItems[idx].classList.remove('completed');
                    }
                }
            });
        }
    }
}

function renderWeeklyDashboard() {
    const container = document.getElementById('weeklyDashboard');
    container.innerHTML = '';
    
    // Add navigation header
    const navHeader = document.createElement('div');
    navHeader.style.cssText = 'display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; padding: 12px 20px; background: var(--col-header); border-radius: 14px; box-shadow: var(--card-shadow);';
    
    const today = new Date();
    const startOfWeek = new Date(today);
    const weekStartDayDash = parseInt(userSettings.weekStart) || 0;
    const diffDash = (today.getDay() - weekStartDayDash + 7) % 7;
    startOfWeek.setDate(today.getDate() - diffDash + (weekOffset * 7)); // Apply week offset
    
    const endOfWeek = new Date(startOfWeek);
    endOfWeek.setDate(startOfWeek.getDate() + 6);
    
    const weekLabel = weekOffset === 0 ? 'This Week' : 
                      weekOffset === -1 ? 'Last Week' :
                      weekOffset === 1 ? 'Next Week' :
                      weekOffset < 0 ? `${Math.abs(weekOffset)} Weeks Ago` :
                      `${weekOffset} Weeks Ahead`;
    
    const dateRange = `${startOfWeek.toLocaleDateString('en-US', {month: 'short', day: 'numeric'})} - ${endOfWeek.toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric'})}`;
    
    navHeader.innerHTML = `
        <button onclick="changeWeek(-1)" style="background: rgba(255,255,255,0.2); color: white; border: none; padding: 10px 15px; border-radius: 8px; cursor: pointer; font-size: 18px; font-weight: bold; transition: background 0.2s;" onmouseover="this.style.background='rgba(255,255,255,0.32)'" onmouseout="this.style.background='rgba(255,255,255,0.2)'">◀</button>
        <div style="text-align: center;">
            <div style="font-size: 18px; font-weight: 700; color: white;">${weekLabel}</div>
            <div style="font-size: 13px; color: rgba(255,255,255,0.75); margin-top: 4px;">${dateRange}</div>
        </div>
        <button onclick="changeWeek(1)" style="background: rgba(255,255,255,0.2); color: white; border: none; padding: 10px 15px; border-radius: 8px; cursor: pointer; font-size: 18px; font-weight: bold; transition: background 0.2s;" onmouseover="this.style.background='rgba(255,255,255,0.32)'" onmouseout="this.style.background='rgba(255,255,255,0.2)'">▶</button>
    `;
    
    container.appendChild(navHeader);
    
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    
    for (let i = 0; i < 7; i++) {
        const currentDay = new Date(startOfWeek);
        currentDay.setDate(startOfWeek.getDate() + i);
        const dateStr = currentDay.toLocaleDateString('en-CA');
        
        // Get tasks for this day
        const dayTasks = allTasks.filter(t => t.date === dateStr);
        const totalTasks = dayTasks.length;
        const completedTasks = dayTasks.filter(t => t.completed).length;
        const percentage = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;
        
        // Filter by category if needed
        const filteredTasks = (currentCategory === 'all' 
            ? dayTasks 
            : dayTasks.filter(t => t.cat === currentCategory))
            .filter(t => aiSearchFilter ? t.name.toLowerCase().includes(aiSearchFilter.toLowerCase()) : true);
        
        const card = document.createElement('div');

        // Colour state classes
        const todayStr = new Date().toLocaleDateString('en-CA');
        const isToday  = dateStr === todayStr;
        const isPast   = currentDay < new Date() && !isToday;
        const allDone  = totalTasks > 0 && completedTasks === totalTasks;
        card.className = 'day-card'
            + (isToday ? ' is-today' : '')
            + (isPast  ? ' is-past'  : '')
            + (allDone ? ' all-done' : '');
        
        // Format date as DD/MM/YYYY
        const day = String(currentDay.getDate()).padStart(2, '0');
        const month = String(currentDay.getMonth() + 1).padStart(2, '0');
        const year = currentDay.getFullYear();
        const formattedDate = `${day}/${month}/${year}`;
        
        const targetOffset = 326.7 - (percentage / 100 * 326.7);
        
        card.innerHTML = `
            <div class="day-card-header">
                <div>
                    <div class="day-name">${days[i]}</div>
                    <div class="day-date">${formattedDate}</div>
                </div>
            </div>
            
            <div class="day-progress">
                <svg width="120" height="120">
                    <circle class="day-progress-bg" cx="60" cy="60" r="52" stroke-width="12" fill="transparent"></circle>
                    <circle class="day-progress-fill" cx="60" cy="60" r="52" stroke-width="12" fill="transparent" 
                            stroke-dasharray="326.7" stroke-dashoffset="326.7" stroke-linecap="round" data-target="${targetOffset}"></circle>
                </svg>
                <div class="day-progress-text" style="opacity: 0;">${percentage}%</div>
            </div>
            
            <div class="day-stats" style="opacity: 0;">
                <div class="day-stat">
                    <div class="day-stat-value">${totalTasks}</div>
                    <div class="day-stat-label">Tasks</div>
                </div>
                <div class="day-stat">
                    <div class="day-stat-value">${completedTasks}</div>
                    <div class="day-stat-label">Done</div>
                </div>
            </div>
            
            <div class="day-tasks-list" style="opacity: 0;">
                ${filteredTasks.length === 0 
                    ? '<div style="text-align: center; padding: 20px; opacity: 0.5; font-size: 13px;">No tasks</div>' 
                    : filteredTasks.map(task => {
                            const catColor = { work:'#0984e3', home:'#6c5ce7', personal:'#00b894', urgent:'#d63031' };
                            const col = catColor[task.cat] || 'var(--primary)';
                            const timeStr = (task.startTime || task.time || task.endTime)
                                ? `<span style="margin-left: auto; opacity: 0.6; font-size: 11px;">${(task.startTime || task.time) && task.endTime ? `${task.startTime || task.time} → ${task.endTime}` : (task.startTime || task.time) ? `start: ${task.startTime || task.time}` : `end: ${task.endTime}`}</span>`
                                : '';
                            return `<div class="day-task-item ${task.completed ? 'completed' : ''}" style="border-left-color:${col}">
                                <input type="checkbox" ${task.completed ? 'checked' : ''} onchange="toggleTask('${task.id}')" style="accent-color:${col};">
                                <span>${esc(task.name)}</span>
                                ${timeStr}
                            </div>`;
                        }).join('')}
            </div>
        `;
        
        container.appendChild(card);
        
        // Trigger animations after DOM update
        setTimeout(() => {
            const circle = card.querySelector('.day-progress-fill');
            const progressText = card.querySelector('.day-progress-text');
            const stats = card.querySelector('.day-stats');
            const tasksList = card.querySelector('.day-tasks-list');
            
            if (circle) {
                circle.style.strokeDashoffset = targetOffset;
            }
            if (progressText) {
                progressText.style.transition = 'opacity 0.5s ease, transform 0.5s ease';
                progressText.style.opacity = '1';
            }
            if (stats) {
                stats.style.transition = 'opacity 0.5s ease, transform 0.5s ease';
                stats.style.opacity = '1';
            }
            if (tasksList) {
                tasksList.style.transition = 'opacity 0.5s ease, transform 0.5s ease';
                tasksList.style.opacity = '1';
            }
        }, i * 100 + 50);
    }
}

// =====================================================================
// RENDERING & UI
// =====================================================================
function renderTasks() {
    const prev = document.getElementById('prev');
    const now  = document.getElementById('now');
    const up   = document.getElementById('up');
    prev.innerHTML = '';
    now.innerHTML  = '';
    up.innerHTML   = '';

    const todayStr = getTodayStr();
    
    // Calculate week start based on weekStart setting (0=Sun, 1=Mon)
    const weekStartDay = parseInt(userSettings.weekStart) || 0;
    const sunStr = (() => {
        const d = new Date();
        const currentDay = d.getDay(); // 0=Sun, 1=Mon...
        const diff = (currentDay - weekStartDay + 7) % 7;
        d.setDate(d.getDate() - diff + (barGraphWeekOffset * 7));
        return d.toLocaleDateString('en-CA');
    })();

    // Day labels starting from weekStartDay
    const allDays = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    const days = [...allDays.slice(weekStartDay), ...allDays.slice(0, weekStartDay)];

    let stats = [0,0,0,0,0,0,0], doneStats = [0,0,0,0,0,0,0];
    
    let filtered = [...allTasks];
    if (currentCategory !== 'all') filtered = filtered.filter(t => t.cat === currentCategory);
    if (aiSearchFilter) filtered = filtered.filter(t => t.name.toLowerCase().includes(aiSearchFilter.toLowerCase()));

    // Calculate stats from ALL tasks for accurate bar graph
    let allTasksForStats = allTasks;
    if (currentCategory !== 'all') allTasksForStats = allTasksForStats.filter(t => t.cat === currentCategory);

    allTasksForStats.forEach(t => {
        const tDate = new Date(t.date + 'T00:00:00');
        const diff  = Math.round((tDate - new Date(sunStr + 'T00:00:00')) / 86400000);
        if (diff >= 0 && diff < 7) { 
            stats[diff]++; 
            if (t.completed) doneStats[diff]++;
        }
    });
    
    // Update bar graph week label
    updateBarGraphWeekLabel();

    // Group tasks by category
    const overdueByDate = {};  // { "2025-02-10": [tasks...] }
    const todayTasks = [];
    const upcomingByDate = {}; // { "2025-02-16": [tasks...] }
    
    filtered.forEach(t => {
        // Skip completed tasks
        if (t.completed) return;
        
        // Overdue: uses module-scope isTaskOverdue utility
        const isOverdue = () => isTaskOverdue(t);
        
        if (t.date === todayStr) {
            if (isOverdue()) {
                // Today's overdue task
                if (!overdueByDate[t.date]) overdueByDate[t.date] = [];
                overdueByDate[t.date].push(t);
            } else {
                todayTasks.push(t);
            }
        } else if (t.date < todayStr) {
            // Past overdue tasks
            if (!overdueByDate[t.date]) overdueByDate[t.date] = [];
            overdueByDate[t.date].push(t);
        } else {
            // Future tasks
            if (!upcomingByDate[t.date]) upcomingByDate[t.date] = [];
            upcomingByDate[t.date].push(t);
        }
    });

    // Render OVERDUE with date subheadings (oldest first)
    const overdueDates = Object.keys(overdueByDate).sort();
    overdueDates.forEach(date => {
        // Create date subheading
        const dateHeader = document.createElement('div');
        dateHeader.style.cssText = 'font-weight: 600; font-size: 11px; opacity: 0.7; margin: 12px 0 6px 0; padding-left: 4px;';
        dateHeader.textContent = formatDate(date);
        prev.appendChild(dateHeader);
        
        // Sort tasks by time (earliest first), tasks without time come last
        const sortedTasks = overdueByDate[date].sort((a, b) => {
            const at = a.startTime || a.time;
            const bt = b.startTime || b.time;
            if (!at && !bt) return 0;
            if (!at) return 1;
            if (!bt) return -1;
            return at.localeCompare(bt);
        });
        
        // Render tasks for this date
        sortedTasks.forEach(t => {
            const li = createTaskElement(t);
            prev.appendChild(li);
        });
    });

    // Sort today's tasks by time (earliest first)
    const sortedTodayTasks = todayTasks.sort((a, b) => {
        if (!a.time && !b.time) return 0;
        if (!a.time) return 1;
        if (!b.time) return -1;
        return a.time.localeCompare(b.time);
    });

    // Render TODAY (no date header needed)
    sortedTodayTasks.forEach(t => {
        const li = createTaskElement(t);
        now.appendChild(li);
    });

    // Render UPCOMING with date subheadings (soonest first)
    const upcomingDates = Object.keys(upcomingByDate).sort();
    upcomingDates.forEach(date => {
        // Create date subheading
        const dateHeader = document.createElement('div');
        dateHeader.style.cssText = 'font-weight: 600; font-size: 11px; opacity: 0.7; margin: 12px 0 6px 0; padding-left: 4px;';
        dateHeader.textContent = formatDate(date);
        up.appendChild(dateHeader);
        
        // Sort tasks by time (earliest first), tasks without time come last
        const sortedTasks = upcomingByDate[date].sort((a, b) => {
            if (!a.time && !b.time) return 0;
            if (!a.time) return 1;
            if (!b.time) return -1;
            return a.time.localeCompare(b.time);
        });
        
        // Render tasks for this date
        sortedTasks.forEach(t => {
            const li = createTaskElement(t);
            up.appendChild(li);
        });
    });

    const max = Math.max(...stats, 8);
    document.getElementById('y-max').innerText = max;

    days.forEach((_, i) => {
        const pBar = document.getElementById(`planned-${i}`);
        const dBar = document.getElementById(`done-${i}`);
        
        // Calculate heights - if no tasks, both should be 0%
        const plannedHeight = stats[i] > 0 ? `${(stats[i]/max)*100}%` : '0%';
        const doneHeight = stats[i] > 0 ? `${(doneStats[i]/max)*100}%` : '0%';
        
        if (pBar) pBar.style.height = plannedHeight;
        if (dBar) dBar.style.height = doneHeight;
    });
    
    // Calculate completion percentage for the selected week (respects weekStart setting)
    const pctWeekStart = new Date();
    const pctDiff = (pctWeekStart.getDay() - weekStartDay + 7) % 7;
    pctWeekStart.setDate(pctWeekStart.getDate() - pctDiff + (barGraphWeekOffset * 7));
    const pctWeekEnd = new Date(pctWeekStart);
    pctWeekEnd.setDate(pctWeekStart.getDate() + 6);
    
    const weekStartStr = pctWeekStart.toLocaleDateString('en-CA');
    const weekEndStr = pctWeekEnd.toLocaleDateString('en-CA');
    
    // Only count tasks up to and including today (can't complete future tasks)
    const todayForPct = getTodayStr();
    const relevantTasks = allTasksForStats.filter(t => t.date >= weekStartStr && t.date <= weekEndStr && t.date <= todayForPct);
    
    const total = relevantTasks.length;
    const done = relevantTasks.filter(t => t.completed).length;
    const pct = total > 0 ? (done/total)*100 : 0;
    
    const progressCircle = document.getElementById('progressCircle');
    const pctLabel = document.getElementById('pctLabel');
    
    if (progressCircle) {
        progressCircle.style.strokeDashoffset = 264 - (pct/100*264);
    }
    if (pctLabel) {
        pctLabel.innerText = Math.round(pct) + "%";
    }
}

// Helper function to create task element
// =====================================================================
// GLOBAL OVERDUE UTILITY — used by render loop + future productivity counter
// =====================================================================
function isTaskOverdue(t) {
    const todayStr = getTodayStr(); // use local date, not UTC
    if (t.completed) return false;
    if (t.date < todayStr) return true;
    if (t.date === todayStr) {
        const overdueAt = t.endTime || t.startTime || t.time;
        if (overdueAt) {
            const now = new Date();
            const [hours, minutes] = overdueAt.split(':').map(Number);
            const dt = new Date(); dt.setHours(hours, minutes, 0, 0);
            return now > dt;
        }
    }
    return false;
}

function createTaskElement(t) {
    const li = document.createElement('li');
    li.style.borderLeftColor = `var(--cat-${t.cat})`;
    
    const _st = t.startTime || t.time;  // backwards-compatible
    const _et = t.endTime || null;
    const timeDisplay = (_st || _et)
        ? ` <span style="font-size: 11px; opacity: 0.7;">(${
            _st && _et ? `${_st} → ${_et}` :  // both: 09:00 → 10:30
            _st        ? `start: ${_st}`    :  // start only
                         `end: ${_et}`         // end only
          })</span>`
        : '';

    const recurIcons = { daily: '🔁', weekly: '📅', monthly: '🗓️' };
    const recurBadge = t.recur
        ? ` <span title="Repeats ${t.recur}" style="font-size:10px;opacity:0.6;">${recurIcons[t.recur] || '🔁'} ${t.recur}</span>`
        : '';

    li.innerHTML = `<div><input type="checkbox" ${t.completed?'checked':''} onchange="toggleTask('${t.id}')">
        <span style="${t.completed ? 'text-decoration: line-through; opacity: 0.5;' : ''}">${esc(t.name)}${timeDisplay}${recurBadge}</span></div>
        <div><button class="btn-icon" onclick="editTask('${t.id}')" title="Edit">✏️</button><button class="btn-icon" onclick="deleteTask('${t.id}')" title="Delete">🗑️</button></div>`;

    return li;
}

// Helper function to format date (e.g., "Mon, Feb 10")
function formatDate(dateStr) {
    const date = new Date(dateStr + 'T00:00:00');
    const today = new Date(getTodayStr() + 'T00:00:00');
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    
    // Check if it's today or tomorrow
    if (dateStr === getTodayStr()) return 'Today';
    if (dateStr === tomorrow.toLocaleDateString('en-CA')) return 'Tomorrow';
    
    // Format as "Mon, Feb 10"
    const options = { weekday: 'short', month: 'short', day: 'numeric' };
    return date.toLocaleDateString('en-US', options);
}

// =====================================================================
// COMPLETION TRENDS GRAPH
// =====================================================================
function renderTrendsGraph() {
    const canvas = document.getElementById('trendsCanvas');
    if (!canvas) return;
    
    const ctx = canvas.getContext('2d');
    const container = canvas.parentElement;
    
    // Set canvas size - wider on mobile for scrolling
    const isMobile = window.innerWidth <= 768;
    canvas.width = isMobile ? Math.max(800, container.clientWidth) : container.clientWidth;
    canvas.height = container.clientHeight;
    
    // Calculate month to display based on offset
    const today = new Date();
    const viewYear = today.getFullYear();
    const viewMonth = today.getMonth() + trendsMonthOffset;
    
    // Adjust year if month offset goes to different year
    const displayDate = new Date(viewYear, viewMonth, 1);
    const displayYear = displayDate.getFullYear();
    const displayMonth = displayDate.getMonth();
    
    // Get last day of the display month
    const lastDayOfMonth = new Date(displayYear, displayMonth + 1, 0).getDate();
    
    // If viewing current month, only show up to today, otherwise show full month
    const isCurrentMonth = (displayYear === today.getFullYear() && displayMonth === today.getMonth());
    const lastDay = isCurrentMonth ? today.getDate() : lastDayOfMonth;
    
    // Update month label
    const monthLabel = document.getElementById('trendsMonthLabel');
    if (monthLabel) {
        const monthName = displayDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
        monthLabel.textContent = `📈 ${monthName} Completion Trends`;
    }
    
    // Show/hide next button (can't go to future months)
    const nextBtn = document.getElementById('trendsNextBtn');
    if (nextBtn) {
        nextBtn.style.visibility = trendsMonthOffset >= 0 ? 'hidden' : 'visible';
    }
    
    // Show/hide Today button (only show when not on current month)
    const todayBtn = document.getElementById('trendsTodayBtn');
    if (todayBtn) {
        todayBtn.style.display = trendsMonthOffset === 0 ? 'none' : 'inline-block';
    }
    
    // Calculate daily completion rates for the display month
    const days = [];
    for (let i = 1; i <= lastDay; i++) {
        const day = new Date(displayYear, displayMonth, i);
        const dayStr = day.toLocaleDateString('en-CA');
        
        const dayTasks = allTasks.filter(t => t.date === dayStr);
        const completed = dayTasks.filter(t => t.completed).length;
        const total = dayTasks.length;
        const percentage = total > 0 ? (completed / total) * 100 : 0;
        
        const isToday = isCurrentMonth && (i === today.getDate());
        
        days.push({
            day: i,
            percentage: Math.round(percentage),
            completed,
            total,
            date: dayStr,
            isToday
        });
    }
    
    // Calculate stats - ONLY from days with tasks
    const daysWithTasks = days.filter(d => d.total > 0);
    const avgCompletion = daysWithTasks.length > 0 
        ? daysWithTasks.reduce((sum, d) => sum + d.percentage, 0) / daysWithTasks.length 
        : 0;
    const bestDay = daysWithTasks.length > 0 
        ? Math.max(...daysWithTasks.map(d => d.percentage))
        : 0;
    
    // Calculate perfect days - total days with 100% completion in the month (not consecutive)
    let perfectDays = 0;
    for (let i = 0; i < days.length; i++) {
        if (days[i].total > 0 && days[i].percentage === 100) {
            perfectDays++;
        }
    }
    
    // Calculate consecutive streak using shared function (same logic everywhere)
    const consecutiveStreak = calcStreak();
    let bestStreak = consecutiveStreak;
    
    // Calculate best streak ACROSS ALL TIME using same shared logic
    // (walk all unique dates and find the longest consecutive run)
    // Exclude future dates — best streak should only grow day by day, not when future tasks are ticked
    const todayStr = new Date().toISOString().split('T')[0];
    const allUniqueDates = [...new Set(allTasks.map(t => t.date).filter(Boolean))].sort().filter(d => d <= todayStr);
    const dateMap2 = {};
    allTasks.forEach(t => {
        if (!t.date) return;
        if (!dateMap2[t.date]) dateMap2[t.date] = { total:0, done:0 };
        dateMap2[t.date].total++;
        if (t.completed) dateMap2[t.date].done++;
    });
    let currentStreakCount = 0;
    for (const dateStr of allUniqueDates) {
        const d = dateMap2[dateStr];
        if (d.total > 0 && d.done === d.total) {
            currentStreakCount++;
            if (currentStreakCount > bestStreak) bestStreak = currentStreakCount;
        } else if (d.total > 0) {
            currentStreakCount = 0;
        }
    }
    
    // Update stats display
    document.getElementById('avgCompletion').textContent = Math.round(avgCompletion) + '%';
    document.getElementById('bestWeek').textContent = bestDay + '%';
    document.getElementById('currentStreak').textContent = perfectDays;
    
    // Update streak counter and fire emoji
    const streakCounter = document.getElementById('streakCounter');
    const bestStreakCounter = document.getElementById('bestStreakCounter');
    const fireEmoji = document.getElementById('fireEmoji');
    
    if (streakCounter) {
        streakCounter.textContent = consecutiveStreak;
    }
    
    if (bestStreakCounter) {
        bestStreakCounter.textContent = bestStreak;
    }
    
    if (fireEmoji) {
        // Remove all streak classes
        fireEmoji.className = 'fire-emoji';
        
        // Add appropriate streak class based on consecutive days
        // Progressive glow over 5 days, then constant
        if (consecutiveStreak === 0) {
            // No class - dim fire
        } else if (consecutiveStreak === 1) {
            fireEmoji.classList.add('streak-1');  // Day 1 - Starting glow
        } else if (consecutiveStreak === 2) {
            fireEmoji.classList.add('streak-2');  // Day 2 - Building glow
        } else if (consecutiveStreak === 3) {
            fireEmoji.classList.add('streak-3');  // Day 3 - Strong glow
        } else if (consecutiveStreak === 4) {
            fireEmoji.classList.add('streak-4');  // Day 4 - Very strong glow
        } else if (consecutiveStreak >= 5) {
            fireEmoji.classList.add('streak-5');  // Day 5+ - MAXIMUM glow (constant)! 🔥
        }
    }
    
    // Hide the change indicator - it was confusing (comparing yesterday vs today)
    const avgChange = document.getElementById('avgChange');
    if (avgChange) {
        avgChange.textContent = '';
        avgChange.className = 'trend-change';
    }
    
    // Draw graph
    const padding = 40;
    const paddingBottom = 50; // Extra space for all date labels
    const width = canvas.width - padding * 2;
    const height = canvas.height - padding - paddingBottom;
    const maxY = 100;
    
    // Draw grid lines
    ctx.strokeStyle = getComputedStyle(document.body).getPropertyValue('--border');
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
        const y = padding + (height / 4) * i;
        ctx.beginPath();
        ctx.moveTo(padding, y);
        ctx.lineTo(canvas.width - padding, y);
        ctx.stroke();
        
        // Y-axis labels
        ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--text');
        ctx.font = '11px Poppins';
        ctx.textAlign = 'right';
        ctx.fillText(`${100 - i * 25}%`, padding - 10, y + 4);
    }
    
    // Draw line graph with gradient fill
    const gradient = ctx.createLinearGradient(0, padding, 0, padding + height);
    gradient.addColorStop(0, 'rgba(102, 126, 234, 0.3)');
    gradient.addColorStop(1, 'rgba(102, 126, 234, 0.05)');
    
    ctx.fillStyle = gradient;
    ctx.beginPath();
    
    const stepX = width / (days.length - 1);
    
    // Create filled area
    ctx.moveTo(padding, padding + height);
    days.forEach((day, i) => {
        const x = padding + stepX * i;
        const y = padding + height - (day.percentage / maxY) * height;
        ctx.lineTo(x, y);
    });
    ctx.lineTo(padding + stepX * (days.length - 1), padding + height);
    ctx.closePath();
    ctx.fill();
    
    // Draw line
    ctx.strokeStyle = '#667eea';
    ctx.lineWidth = 2;
    ctx.beginPath();
    days.forEach((day, i) => {
        const x = padding + stepX * i;
        const y = padding + height - (day.percentage / maxY) * height;
        
        if (i === 0) {
            ctx.moveTo(x, y);
        } else {
            ctx.lineTo(x, y);
        }
    });
    ctx.stroke();
    
    // Draw points only for days with tasks or today
    days.forEach((day, i) => {
        const x = padding + stepX * i;
        const y = padding + height - (day.percentage / maxY) * height;
        
        if (day.total > 0 || day.isToday) {
            // Point
            ctx.fillStyle = day.isToday ? '#e74c3c' : '#667eea';
            ctx.beginPath();
            ctx.arc(x, y, day.isToday ? 5 : 4, 0, Math.PI * 2);
            ctx.fill();
            
            // Inner circle
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(x, y, 2, 0, Math.PI * 2);
            ctx.fill();
        }
    });
    
    // Draw ALL date labels (1, 2, 3, 4...)
    ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--text');
    const todayDate = lastDay; // number of days displayed this month
    ctx.font = todayDate <= 15 ? '9px Poppins' : '8px Poppins'; // Smaller font for more days
    ctx.textAlign = 'center';
    
    days.forEach((day, i) => {
        const x = padding + stepX * i;
        const y = padding + height + 15;
        
        // Highlight today's date
        if (day.isToday) {
            ctx.font = 'bold ' + (todayDate <= 15 ? '10px' : '9px') + ' Poppins';
            ctx.fillStyle = '#e74c3c';
            ctx.fillText(day.day, x, y);
            ctx.font = todayDate <= 15 ? '9px Poppins' : '8px Poppins';
            ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--text');
        } else {
            ctx.fillText(day.day, x, y);
        }
    });
    
    // Draw month name
    const monthName = today.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    ctx.font = 'bold 11px Poppins';
    ctx.textAlign = 'center';
    ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--text');
    ctx.fillText(monthName, canvas.width / 2, canvas.height - 5);
    
    // Update scroll indicator
    updateTrendsScrollIndicator();
}

// =====================================================================
// TRENDS SCROLL INDICATOR
// =====================================================================
function updateTrendsScrollIndicator() {
    const wrapper = document.getElementById('trendsWrapper');
    const thumb = document.getElementById('trendsScrollThumb');
    
    if (!wrapper || !thumb) return;
    
    const scrollWidth = wrapper.scrollWidth;
    const clientWidth = wrapper.clientWidth;
    const scrollLeft = wrapper.scrollLeft;
    
    // Calculate thumb width and position
    const thumbWidth = (clientWidth / scrollWidth) * 100;
    const thumbPosition = (scrollLeft / scrollWidth) * 100;
    
    thumb.style.width = thumbWidth + '%';
    thumb.style.marginLeft = thumbPosition + '%';
}

// Add scroll listener to update indicator
document.addEventListener('DOMContentLoaded', () => {
    const wrapper = document.getElementById('trendsWrapper');
    if (wrapper) {
        wrapper.addEventListener('scroll', updateTrendsScrollIndicator);
        // Initial update
        setTimeout(updateTrendsScrollIndicator, 500);
    }

    // Close delete-OTP modal when clicking the dark overlay
    const delOverlay = document.getElementById('deleteOtpModal');
    if (delOverlay) {
        delOverlay.addEventListener('click', function(e) {
            if (e.target === this) closeDeleteOtpModal();
        });
    }
});

// =====================================================================
// COMPLETED PAGE helpers
// =====================================================================
// showCompletedHistory kept as alias for any legacy calls
window.showCompletedHistory = function() { switchView('completed'); };

window.closeCompletedModal = function() {
    // legacy — completed is now a full inline page, nothing to close
};

window.clearAllCompletedTasks = function() {
    const completedTasks = allTasks.filter(t => t.completed);
    if (completedTasks.length === 0) { alert('No completed tasks to clear.'); return; }
    const confirmed = confirm(`Are you sure you want to delete all ${completedTasks.length} completed task(s)? This cannot be undone.`);
    if (confirmed) {
        Promise.all(completedTasks.map(task => remove(ref(db, `users/${currentUserId}/tasks/${task.id}`))))
            .then(() => { if (currentView === 'completed') renderCompletedPage(); })
            .catch(() => alert('Failed to delete some tasks. Please try again.'));
    }
};

window.closeModalOnOverlay = function(event, modalId) {
    if (modalId === 'missedModal' && event.target.id === 'missedModal') {
        closeMissedModal();
    }
};

// =====================================================================
// SWIPE GESTURE NAVIGATION - FIXED VERSION
// =====================================================================

let touchStartX = 0;
let touchStartY = 0;
let isSwiping = false;

// For touchpad
let wheelDeltaX = 0;
let wheelTimeout = null;

const MIN_SWIPE_DISTANCE = 80;
const MIN_WHEEL_DELTA = 100;

// Add animation CSS
const swipeAnimationStyle = document.createElement('style');
swipeAnimationStyle.textContent = `
    #app-dashboard {
        transition: transform 0.3s cubic-bezier(0.25, 0.46, 0.45, 0.94), opacity 0.3s ease;
    }
    
    #app-dashboard.swipe-left {
        animation: slideLeft 0.3s cubic-bezier(0.25, 0.46, 0.45, 0.94) forwards;
    }
    
    #app-dashboard.swipe-right {
        animation: slideRight 0.3s cubic-bezier(0.25, 0.46, 0.45, 0.94) forwards;
    }
    
    @keyframes slideLeft {
        0% { transform: translateX(0); opacity: 1; }
        100% { transform: translateX(-30%); opacity: 0; }
    }
    
    @keyframes slideRight {
        0% { transform: translateX(0); opacity: 1; }
        100% { transform: translateX(30%); opacity: 0; }
    }
    
    .swipe-indicator {
        position: fixed;
        top: 50%;
        transform: translateY(-50%);
        font-size: 60px;
        color: var(--primary);
        opacity: 0;
        pointer-events: none;
        z-index: 99999;
        transition: opacity 0.2s, transform 0.2s;
        filter: drop-shadow(0 4px 8px rgba(0,0,0,0.3));
    }
    
    .swipe-indicator.left {
        left: 40px;
    }
    
    .swipe-indicator.right {
        right: 40px;
    }
    
    .swipe-indicator.show {
        opacity: 0.9;
        animation: pulse 0.6s ease-in-out infinite;
    }
    
    @keyframes pulse {
        0%, 100% { transform: translateY(-50%) scale(1); }
        50% { transform: translateY(-50%) scale(1.15); }
    }
`;
document.head.appendChild(swipeAnimationStyle);

// Create swipe indicators
const leftIndicator = document.createElement('div');
leftIndicator.className = 'swipe-indicator left';
leftIndicator.textContent = '◀';
document.body.appendChild(leftIndicator);

const rightIndicator = document.createElement('div');
rightIndicator.className = 'swipe-indicator right';
rightIndicator.textContent = '▶';
document.body.appendChild(rightIndicator);

// Get current view helper
function getCurrentViewState() {
    return currentView; // 'today', 'week', or 'completed'
}

// Set view with animation
function navigateToViewAnimated(direction) {
    const currentState = getCurrentViewState();
    const dashboard = document.getElementById('app-dashboard');
    
    let targetView = null;
    if (direction === 'next') {
        if (currentState === 'week')      targetView = 'today';
        else if (currentState === 'today') targetView = 'completed';
    } else if (direction === 'prev') {
        if (currentState === 'completed') targetView = 'today';
        else if (currentState === 'today') targetView = 'week';
    }
    
    if (!targetView) return;
    
    const animClass = direction === 'next' ? 'swipe-left' : 'swipe-right';
    dashboard.classList.add(animClass);
    
    setTimeout(() => {
        document.getElementById('view-' + targetView)?.click();
        
        dashboard.classList.remove(animClass);
        dashboard.style.transform = '';
        dashboard.style.opacity = '';
        
        dashboard.style.transform = direction === 'next' ? 'translateX(30%)' : 'translateX(-30%)';
        dashboard.style.opacity = '0';
        
        setTimeout(() => {
            dashboard.style.transform = 'translateX(0)';
            dashboard.style.opacity = '1';
        }, 50);
    }, 300);
}

// Touch handlers
function onTouchStart(e) {
    const target = e.target;
    
    // Skip on interactive elements
    if (target.tagName === 'INPUT' || 
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.closest('button') ||
        target.closest('canvas') ||
        target.closest('.ai-panel') ||
        target.closest('.modal') ||
        target.closest('.verify-popup-overlay') ||
        target.closest('#auth-screen')) {
        return;
    }
    
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
    isSwiping = true;
}

function onTouchMove(e) {
    if (!isSwiping) return;
    
    const touchCurrentX = e.touches[0].clientX;
    const touchCurrentY = e.touches[0].clientY;
    const deltaX = touchCurrentX - touchStartX;
    const deltaY = touchCurrentY - touchStartY;
    
    // Check if it's a horizontal swipe
    if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > 30) {
        // Show indicator
        if (deltaX > 0) {
            leftIndicator.classList.add('show');
            rightIndicator.classList.remove('show');
        } else {
            rightIndicator.classList.add('show');
            leftIndicator.classList.remove('show');
        }
    }
}

function onTouchEnd(e) {
    if (!isSwiping) return;
    
    const touchEndX = e.changedTouches[0].clientX;
    const touchEndY = e.changedTouches[0].clientY;
    const deltaX = touchEndX - touchStartX;
    const deltaY = touchEndY - touchStartY;
    
    isSwiping = false;
    leftIndicator.classList.remove('show');
    rightIndicator.classList.remove('show');
    
    // Check if it's a valid horizontal swipe
    if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > MIN_SWIPE_DISTANCE) {
        if (deltaX > 0) {
            // Swipe right - go to previous view
            navigateToViewAnimated('prev');
        } else {
            // Swipe left - go to next view
            navigateToViewAnimated('next');
        }
    }
}

// Touchpad handler
function onWheel(e) {
    // Only handle horizontal scroll
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 10) {
        e.preventDefault();
        
        wheelDeltaX += e.deltaX;
        
        // Show indicator
        if (e.deltaX > 0) {
            rightIndicator.classList.add('show');
            leftIndicator.classList.remove('show');
        } else {
            leftIndicator.classList.add('show');
            rightIndicator.classList.remove('show');
        }
        
        clearTimeout(wheelTimeout);
        wheelTimeout = setTimeout(() => {
            leftIndicator.classList.remove('show');
            rightIndicator.classList.remove('show');
            
            if (Math.abs(wheelDeltaX) > MIN_WHEEL_DELTA) {
                if (wheelDeltaX > 0) {
                    // Scroll right - go to next view
                    navigateToViewAnimated('next');
                } else {
                    // Scroll left - go to previous view
                    navigateToViewAnimated('prev');
                }
            }
            wheelDeltaX = 0;
        }, 100);
    }
}

// Add event listeners
document.addEventListener('touchstart', onTouchStart, { passive: true });
document.addEventListener('touchmove', onTouchMove, { passive: true });
document.addEventListener('touchend', onTouchEnd, { passive: true });
document.addEventListener('wheel', onWheel, { passive: false });

console.log('✅ Swipe navigation enabled!');
console.log('📱 Mobile: Swipe left (next) / right (prev)');
console.log('💻 Laptop: Horizontal touchpad scroll');

// ═══════════════════════════════════════════════════════════════════════
// AI ASSISTANT
// ═══════════════════════════════════════════════════════════════════════
let aiPanelOpen   = false;
let aiLoading     = false;
let aiHistory     = [];          // multi-turn: [{role, content}]
let aiPendingImage = null;       // base64 image waiting to be sent
let aiPendingTasks = [];         // tasks waiting for user confirmation

const AI_SYSTEM = `You are a productivity assistant built into a task manager app called Workflow Pro.
The user manages tasks with these fields: name, date (YYYY-MM-DD), startTime (HH:MM, optional), endTime (HH:MM, optional), cat (work/home/personal/urgent), completed (bool), recur (daily/weekly/monthly or null).

At the start of each user message you will receive a JSON snapshot of the current page state including all task IDs — use them for actions.

You have FIVE modes:

1. GOAL MODE: When user states a goal (e.g. "I want to learn Python"), generate a task roadmap.
   Output ONLY: {"type":"tasks","intro":"...","tasks":[{"name":"...","date":"YYYY-MM-DD","cat":"work","startTime":null,"endTime":null,"recur":null},...]}

2. FILTER MODE: When user asks to show/filter/find tasks.
   Output ONLY: {"type":"filter","message":"...","view":"today","category":"urgent","search":"","dateFrom":"","dateTo":""}

3. ACTION MODE: When user asks to add, edit, delete, complete, uncomplete, or reschedule tasks.
   Output ONLY: {"type":"action","message":"...","ops":[...]}
   
   Each op in ops array is ONE of:
   
   ADD a new task:
   {"op":"add","name":"...","date":"YYYY-MM-DD","cat":"work","startTime":null,"endTime":null,"recur":null}
   
   EDIT an existing task (use id from snapshot):
   {"op":"edit","id":"TASK_ID","name":"...","date":"YYYY-MM-DD","cat":"work","startTime":null,"endTime":null,"recur":null}
   
   DELETE a task:
   {"op":"delete","id":"TASK_ID","name":"TASK_NAME"}
   
   COMPLETE a task:
   {"op":"complete","id":"TASK_ID","name":"TASK_NAME"}
   
   UNCOMPLETE a task:
   {"op":"uncomplete","id":"TASK_ID","name":"TASK_NAME"}
   
   RESCHEDULE (shorthand edit for date only):
   {"op":"reschedule","id":"TASK_ID","name":"TASK_NAME","date":"YYYY-MM-DD"}

   Examples:
   - "add a meeting tomorrow at 9am" → add op with tomorrow's date
   - "delete the gym task" → delete op with that task's id from snapshot
   - "mark all today's work tasks as done" → multiple complete ops
   - "move all overdue tasks to tomorrow" → multiple reschedule ops
   - "rename Buy groceries to Buy groceries and cook dinner" → edit op with new name
   - "reschedule everything from next Monday to next Tuesday" → multiple reschedule ops
   - Multiple ops can be in one response (e.g. delete 3 tasks = 3 delete ops in array)

4. SUMMARY MODE: When user asks "what are my tasks", "how am I doing" etc — reply in conversational text.

5. CHAT MODE: For anything else — reply in plain text.

Rules:
- Always output valid JSON for GOAL, FILTER, ACTION modes — no markdown, no code fences, raw JSON only.
- Dates must be YYYY-MM-DD. Resolve relative dates (today, tomorrow, next Monday) using the today value in the snapshot.
- Keep task names short (< 60 chars).
- Never output partial JSON.
- For recur: only "daily", "weekly", "monthly", or null.
- For ACTION mode, always set a clear "message" summarising what you are about to do.
- If the user's request is ambiguous (e.g. "delete the meeting" but there are 3 meetings), list them and ask which one.`;

// Build a snapshot of current page state to inject into every AI message
function buildPageContext() {
    const todayStr   = getTodayStr();
    const total      = allTasks.length;
    const done       = allTasks.filter(t => t.completed).length;
    const todayTasks = allTasks.filter(t => t.date === todayStr);
    const overdue    = allTasks.filter(t => !t.completed && t.date < todayStr);
    const upcoming   = allTasks.filter(t => !t.completed && t.date > todayStr);

    // Summarise tasks for AI (keep it concise)
    const nearToday = t => Math.abs(new Date(t.date) - new Date(todayStr));
    const taskSummary = allTasks.slice().sort((a, b) => (a.completed - b.completed) || (nearToday(a) - nearToday(b)) || 0).slice(0, 40).map(t => ({
        id: t.id,
        name: t.name,
        date: t.date,
        cat: t.cat,
        completed: t.completed,
        startTime: t.startTime || null,
        endTime: t.endTime || null,
        recur: t.recur || null
    }));

    return JSON.stringify({
        today: todayStr,
        currentView: currentView,
        currentCategory: currentCategory,
        stats: { total, done, todayTotal: todayTasks.length, todayDone: todayTasks.filter(t=>t.completed).length, overdue: overdue.length, upcoming: upcoming.length },
        tasks: taskSummary.map(t => Object.fromEntries(Object.entries(t).filter(([, v]) => v !== null)))
    });
}

window.toggleAIPanel = function() {
    aiPanelOpen = !aiPanelOpen;
    document.getElementById('aiPanel').classList.toggle('open', aiPanelOpen);
    document.getElementById('aiFab').classList.toggle('open', aiPanelOpen);
    if (aiPanelOpen) {
        if (aiHistory.length === 0) showAIWelcome();
        setTimeout(() => document.getElementById('aiInput').focus(), 250);
    }
};

function showAIWelcome() {
    appendAIMessage('ai', `Hi! Here's what I can do:<br>
• <b>Manage tasks</b> — "add a meeting tomorrow at 9am", "delete the gym task", "mark all work tasks done", "move overdue tasks to tomorrow"<br>
• <b>Filter tasks</b> — "show urgent tasks", "show completed work tasks"<br>
• <b>Summarise</b> — "how am I doing?", "what's overdue?"<br>
• <b>Plan goals</b> — "I want to learn Python"<br>
• <b>Upload a schedule image</b> to extract tasks`);
    aiHistory.push({ role: 'assistant', content: '__welcome__' });
}

window.clearAIChat = function() {
    aiHistory = [];
    aiPendingTasks = [];
    document.getElementById('aiMessages').innerHTML = '';
    showAIWelcome();
};

window.aiInputKeydown = function(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendAIMessage();
    }
};

window.autoResizeAI = function(el) {
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 90) + 'px';
};

window.removeAIImage = function() {
    aiPendingImage = null;
    document.getElementById('aiImgPreview').style.display = 'none';
    document.getElementById('aiImgThumb').src = '';
    document.getElementById('aiImageInput').value = '';
};

window.sendAIMessage = async function() {
    if (aiLoading) return;
    const input = document.getElementById('aiInput');
    const text  = input.value.trim();
    if (!text && !aiPendingImage) return;  // allow send with image only

    input.value = '';
    input.style.height = 'auto';

    // Show user message with image in chat bubble if present
    if (aiPendingImage) {
        const imgHtml = `<img class="ai-chat-img" src="data:${aiPendingImage.mimeType};base64,${aiPendingImage.data}" alt="uploaded image">${text ? '<div style="margin-top:4px;">' + esc(text) + '</div>' : ''}`;
        appendAIMessage('user', imgHtml);
    } else {
        appendAIMessage('user', esc(text));
    }

    const todayStr = getTodayStr();
    const pageCtx  = buildPageContext();
    const userContent = `Today's date: ${todayStr}\nPage context: ${pageCtx}\n\nUser message: ${text || 'Please analyze this schedule image and suggest tasks.'}`;

    // Build Gemini parts — text + optional image
    const userParts = [];
    if (aiPendingImage) {
        userParts.push({ inlineData: { mimeType: aiPendingImage.mimeType, data: aiPendingImage.data } });
    }
    userParts.push({ text: userContent });

    aiHistory.push({ role: 'user', content: text || 'Please analyze this schedule image and suggest tasks.' }); // not userContent: its task snapshot would be re-sent with every later message

    // Clear image after sending — track whether an image was included
    const hadImage = !!aiPendingImage;
    removeAIImage();

    // If only an image was sent with no text, append a note to the system context
    if (hadImage && !text) {
        aiHistory[aiHistory.length - 1].content += '\n[User sent an image with no additional text — please analyse it and suggest tasks.]';
    }

    setAILoading(true);
    const typingId = appendAIMessage('ai', '…', true);

    try {
        const PROXY_URL = 'https://asia-southeast1-task-list-tracker-e80d4.cloudfunctions.net/geminiProxy';

        // Build contents — previous history as text, current message with image
        const geminiContents = [
            ...aiHistory.slice(0, -1).map(msg => ({
                role: msg.role === 'assistant' ? 'model' : 'user',
                parts: [{ text: msg.content }]
            })),
            { role: 'user', parts: userParts }
        ];

        const response = await fetch(PROXY_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${await auth.currentUser.getIdToken()}` },
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: AI_SYSTEM }] },
                contents: geminiContents,
                generationConfig: { maxOutputTokens: 5000, temperature: 0.7 }
            })
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error?.message || 'Gemini API error');
        }

        const raw = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
        if (!raw) throw new Error('Empty response from Gemini');

        // Add assistant reply to history (Gemini/multi-turn format)
        aiHistory.push({ role: 'assistant', content: raw });

        removeAIMessage(typingId);

        // Extract the first complete JSON object whose "type" is tasks/filter/action.
        // Uses bracket counting so nested objects/arrays are handled correctly.
        let parsed = null;
        const typeIdx = raw.search(/\{\s*"type"\s*:\s*"(tasks|filter|action)"/);
        if (typeIdx !== -1) {
            let depth = 0, start = -1;
            for (let i = typeIdx; i < raw.length; i++) {
                if (raw[i] === '{') { if (start === -1) start = i; depth++; }
                else if (raw[i] === '}') { depth--; if (depth === 0 && start !== -1) {
                    try { parsed = JSON.parse(raw.slice(start, i + 1)); } catch(e) { parsed = null; }
                    break;
                }}
            }
        }

        if (parsed && parsed.type === 'action' && Array.isArray(parsed.ops) && parsed.ops.length > 0) {
            appendAIMessage('ai', esc(parsed.message || 'Here\'s what I\'ll do:'));
            showAIActionPreview(parsed.ops);
        } else if (parsed && parsed.type === 'filter') {
            applyAIFilter(parsed);
            appendAIMessage('ai', `🔍 ${esc(parsed.message || 'Filter applied.')}`);
        } else if (parsed && parsed.type === 'tasks' && Array.isArray(parsed.tasks) && parsed.tasks.length > 0) {
            aiPendingTasks = parsed.tasks;
            appendAIMessage('ai', esc(parsed.intro || 'Here are the tasks I suggest:'));
            appendAITaskPreview(aiPendingTasks);
        } else {
            appendAIMessage('ai', esc(raw));
        }

    } catch(err) {
        removeAIMessage(typingId);
        appendAIMessage('ai', `❌ ${esc(err.message || 'Something went wrong. Please try again.')}`);
        console.error('AI error:', err);
    } finally {
        setAILoading(false);
    }
};

function setAILoading(state) {
    aiLoading = state;
    document.getElementById('aiSend').disabled = state;
    document.getElementById('aiInput').disabled = state;
}

// ── Action preview & execution ────────────────────────────────────────
const opIcon  = { add:'➕', edit:'✏️', delete:'🗑️', complete:'✅', uncomplete:'↩️', reschedule:'📅' };
const opLabel = { add:'Add', edit:'Edit', delete:'Delete', complete:'Complete', uncomplete:'Uncomplete', reschedule:'Reschedule' };

function showAIActionPreview(ops) {
    const wrap = document.createElement('div');
    wrap.className = 'ai-msg ai';
    wrap.id = 'ai-action-preview-wrap';

    ops.forEach((op, i) => {
        const card = document.createElement('div');
        card.className = 'ai-task-preview';
        card.style.borderLeftColor = op.op === 'delete' ? '#e74c3c'
            : op.op === 'add' ? 'var(--primary)'
            : op.op === 'complete' ? '#2ecc71'
            : '#f39c12';

        let detail = esc(op.name);
        if (op.op === 'add')        detail = `${esc(op.name)} · ${esc(op.date)} · ${esc(op.cat)}`;
        if (op.op === 'reschedule') detail = `${esc(op.name)} → ${esc(op.date)}`;
        if (op.op === 'edit')       detail = `${esc(op.name)} · ${esc(op.date)}`;

        card.innerHTML = `
            <div>
                <div class="atp-name">${opIcon[op.op] || '•'} ${opLabel[op.op] || esc(op.op)}: ${detail}</div>
            </div>
            <button class="atp-remove" onclick="removeAIActionOp(${i})" title="Remove">✕</button>`;
        wrap.appendChild(card);
    });

    const bar = document.createElement('div');
    bar.className = 'ai-confirm-bar';
    bar.innerHTML = `
        <button class="btn-add-all" onclick="confirmAIActions()">✅ Confirm (${ops.length})</button>
        <button class="btn-cancel-tasks" onclick="cancelAIActions()">✕ Cancel</button>`;
    wrap.appendChild(bar);

    document.getElementById('aiMessages').appendChild(wrap);
    wrap.scrollIntoView({ behavior: 'smooth', block: 'end' });

    // Store ops globally
    window._aiPendingOps = ops;
}

window.removeAIActionOp = function(index) {
    if (!window._aiPendingOps) return;
    window._aiPendingOps.splice(index, 1);
    const wrap = document.getElementById('ai-action-preview-wrap');
    if (wrap) wrap.remove();
    if (window._aiPendingOps.length === 0) {
        appendAIMessage('ai', 'All operations removed.');
        return;
    }
    showAIActionPreview(window._aiPendingOps);
};

window.cancelAIActions = function() {
    const wrap = document.getElementById('ai-action-preview-wrap');
    if (wrap) wrap.remove();
    window._aiPendingOps = [];
    appendAIMessage('ai', 'Cancelled. Let me know if you want to do something else.');
};

window.confirmAIActions = async function() {
    const ops = window._aiPendingOps || [];
    if (!ops.length) return;
    if (!currentUserId) { appendAIMessage('ai', '⚠️ Please sign in first.'); return; }

    const wrap = document.getElementById('ai-action-preview-wrap');
    if (wrap) wrap.remove();
    window._aiPendingOps = [];

    let done = 0, errors = 0;

    for (const op of ops) {
        try {
            if (op.op === 'add') {
                const id = Date.now().toString() + Math.random().toString(36).slice(2,6);
                await set(ref(db, `users/${currentUserId}/tasks/${id}`), {
                    name:       op.name,
                    date:       op.date,
                    cat:        op.cat        || 'personal',
                    startTime:  op.startTime  || null,
                    endTime:    op.endTime    || null,
                    recur:      op.recur      || null,
                    completed:  false,
                    completedAt: null
                });
            } else if (op.op === 'edit') {
                await update(ref(db, `users/${currentUserId}/tasks/${op.id}`), {
                    name:      op.name,
                    date:      op.date,
                    cat:       op.cat       || 'personal',
                    startTime: op.startTime || null,
                    endTime:   op.endTime   || null,
                    recur:     op.recur     || null
                });
            } else if (op.op === 'reschedule') {
                await update(ref(db, `users/${currentUserId}/tasks/${op.id}`), { date: op.date });
            } else if (op.op === 'delete') {
                await remove(ref(db, `users/${currentUserId}/tasks/${op.id}`));
                clearTaskNotifications(op.id);
            } else if (op.op === 'complete') {
                await update(ref(db, `users/${currentUserId}/tasks/${op.id}`), {
                    completed: true, completedAt: Date.now()
                });
                clearTaskNotifications(op.id);
            } else if (op.op === 'uncomplete') {
                await update(ref(db, `users/${currentUserId}/tasks/${op.id}`), {
                    completed: false, completedAt: null
                });
            }
            done++;
        } catch(e) {
            console.error('AI action failed:', op, e);
            errors++;
        }
    }

    const summary = errors === 0
        ? `✅ Done! ${done} action${done !== 1 ? 's' : ''} applied successfully.`
        : `⚠️ ${done} succeeded, ${errors} failed. Check console for details.`;
    appendAIMessage('ai', summary);
};

// Apply a filter action from the AI
function applyAIFilter(f) {
    // 1. Set global search filter (works across all views)
    if (f.search !== undefined) {
        aiSearchFilter = f.search || '';
    }

    // 2. Switch view if requested
    if (f.view && f.view !== currentView) {
        const btn = document.getElementById('view-' + f.view);
        if (btn) btn.click();
    }

    // 3. Apply category filter
    if (f.category && f.category !== currentCategory) {
        currentCategory = f.category;
        const catColors = { all:'#34495e', work:'#0984e3', home:'#6c5ce7', personal:'#00b894', urgent:'#d63031' };
        document.querySelectorAll('.cat-tab').forEach(tab => {
            tab.classList.remove('active');
            tab.style.background = '';
            tab.style.color = '';
            const tabCat = tab.getAttribute('onclick')?.match(/filterCategory\('(\w+)'\)/)?.[1];
            if (tabCat === f.category) {
                tab.classList.add('active');
                tab.style.background = catColors[f.category] || '#34495e';
                tab.style.color = 'white';
            }
        });
    }

    // 4. Apply completed-page date range / search
    if (f.view === 'completed' || currentView === 'completed') {
        if (f.search !== undefined) {
            const s = document.getElementById('cpSearch');
            if (s) s.value = f.search || '';
        }
        if (f.dateFrom !== undefined) {
            const d = document.getElementById('cpDateFrom');
            if (d) d.value = f.dateFrom || '';
        }
        if (f.dateTo !== undefined) {
            const d = document.getElementById('cpDateTo');
            if (d) d.value = f.dateTo || '';
        }
        if (typeof renderCompletedPage === 'function') renderCompletedPage();
    }

    // 5. Re-render current view
    if (currentView === 'today') { renderTasks(); renderTrendsGraph(); }
    else if (currentView === 'week') renderWeeklyDashboard();

    // 6. Show active-filter banner so user can clear it
    showAIFilterBanner(f);
}

function showAIFilterBanner(f) {
    let banner = document.getElementById('ai-filter-banner');

    // Build label
    const parts = [];
    if (aiSearchFilter) parts.push(`🔍 "${aiSearchFilter}"`);
    if (f.category && f.category !== 'all') parts.push(`📂 ${f.category}`);
    if (f.dateFrom || f.dateTo) parts.push(`📅 ${f.dateFrom || '…'} → ${f.dateTo || '…'}`);

    if (parts.length === 0) {
        if (banner) banner.remove();
        return;
    }

    if (!banner) {
        banner = document.createElement('div');
        banner.id = 'ai-filter-banner';
        banner.style.cssText = `
            position: fixed; top: 72px; left: 50%; transform: translateX(-50%);
            background: linear-gradient(135deg,#27ae60,#2ecc71);
            color: white; padding: 8px 16px; border-radius: 20px;
            font-family: 'Poppins',sans-serif; font-size: 12px; font-weight: 600;
            display: flex; align-items: center; gap: 10px;
            box-shadow: 0 4px 16px rgba(39,174,96,0.4);
            z-index: 5000; white-space: nowrap;
            animation: swBannerIn 0.3s cubic-bezier(0.34,1.56,0.64,1) both;
        `;
        document.body.appendChild(banner);
    }

    banner.innerHTML = `
        <span>AI Filter: ${parts.join(' · ')}</span>
        <button onclick="clearAIFilter()" style="background:rgba(255,255,255,0.25);border:none;color:white;
            border-radius:10px;padding:2px 8px;cursor:pointer;font-family:inherit;font-size:11px;font-weight:700;">
            ✕ Clear
        </button>
    `;
}

window.clearAIFilter = function() {
    aiSearchFilter = '';
    const banner = document.getElementById('ai-filter-banner');
    if (banner) banner.remove();
    // Reset completed page search too
    const s = document.getElementById('cpSearch');
    if (s) s.value = '';
    // Re-render
    if (currentView === 'today') { renderTasks(); renderTrendsGraph(); }
    else if (currentView === 'week') renderWeeklyDashboard();
    else if (currentView === 'completed' && typeof renderCompletedPage === 'function') renderCompletedPage();
};

let aiMsgCounter = 0;
function appendAIMessage(role, html, isTyping = false) {
    const id  = 'aim-' + (++aiMsgCounter);
    const div = document.createElement('div');
    div.id        = id;
    div.className = `ai-msg ${role}${isTyping ? ' typing' : ''}`;
    if (isTyping) {
        div.innerHTML = `
            <div class="ai-thinking">
                <div class="ai-thinking-icon">
                    <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <circle cx="16" cy="16" r="14" fill="var(--card-bg)"/>
                        <text x="16" y="21" text-anchor="middle" font-size="14" fill="var(--primary)">✦</text>
                    </svg>
                    <div class="ai-thinking-ring"></div>
                </div>
                <div class="ai-thinking-dots">
                    <span></span><span></span><span></span>
                </div>
            </div>`;
    } else {
        // Convert newlines to <br>, allow safe html for welcome italic
        div.innerHTML = html.replace(/\n/g, '<br>');
    }
    document.getElementById('aiMessages').appendChild(div);
    div.scrollIntoView({ behavior: 'smooth', block: 'end' });
    return id;
}

function removeAIMessage(id) {
    const el = document.getElementById(id);
    if (el) el.remove();
}

function appendAITaskPreview(tasks) {
    const wrap = document.createElement('div');
    wrap.className = 'ai-msg ai';
    wrap.id = 'ai-task-preview-wrap';

    tasks.forEach((task, i) => {
        const card = document.createElement('div');
        card.className = 'ai-task-preview';
        card.id = `atp-${i}`;
        const timeStr = task.startTime
            ? (task.endTime ? `${task.startTime}→${task.endTime}` : `start:${task.startTime}`)
            : (task.endTime ? `end:${task.endTime}` : '');
        card.innerHTML = `
            <div>
                <div class="atp-name">${esc(task.name)}</div>
                <div class="atp-meta">${esc(task.date)} · ${esc(task.cat)}${timeStr ? ' · ' + esc(timeStr) : ''}${task.recur ? ' · 🔁' + esc(task.recur) : ''}</div>
            </div>
            <button class="atp-remove" onclick="removeAIPendingTask(${i})" title="Remove">✕</button>`;
        wrap.appendChild(card);
    });

    const bar = document.createElement('div');
    bar.className = 'ai-confirm-bar';
    bar.innerHTML = `
        <button class="btn-add-all" onclick="confirmAddAITasks()">✅ Add all (${tasks.length})</button>
        <button class="btn-cancel-tasks" onclick="cancelAITasks()">✕ Cancel</button>`;
    wrap.appendChild(bar);

    document.getElementById('aiMessages').appendChild(wrap);
    wrap.scrollIntoView({ behavior: 'smooth', block: 'end' });
}

window.removeAIPendingTask = function(index) {
    aiPendingTasks.splice(index, 1);
    // Re-render preview
    const wrap = document.getElementById('ai-task-preview-wrap');
    if (wrap) wrap.remove();
    if (aiPendingTasks.length === 0) {
        appendAIMessage('ai', 'All tasks removed. Tell me if you want a different plan.');
        return;
    }
    appendAITaskPreview(aiPendingTasks);
    // Tell AI the task was removed so history stays in sync
    const msg = `I removed one task. Remaining: ${aiPendingTasks.length}`;
    aiHistory.push({ role: 'user', content: msg });
    aiHistory.push({ role: 'assistant', content: 'Updated the list.' });
};

window.confirmAddAITasks = async function() {
    if (!currentUserId) {
        appendAIMessage('ai', '⚠️ Please sign in to save tasks.');
        return;
    }
    const wrap = document.getElementById('ai-task-preview-wrap');
    if (wrap) wrap.remove();

    let saved = 0, errors = 0;
    for (const task of aiPendingTasks) {
        const taskId = Date.now().toString() + Math.random().toString(36).slice(2,6);
        try {
            await set(ref(db, `users/${currentUserId}/tasks/${taskId}`), {
                name:       task.name,
                date:       task.date,
                cat:        task.cat        || 'personal',
                startTime:  task.startTime  || null,
                endTime:    task.endTime    || null,
                recur:      task.recur      || null,
                completed:  false,
                completedAt: null
            });
            saved++;
        } catch(e) {
            console.error('Failed to save AI task:', task, e);
            errors++;
        }
    }

    const summary = errors === 0
        ? `✅ Added ${saved} task${saved > 1 ? 's' : ''} to your board! You can see and edit them in the task list.`
        : `⚠️ ${saved} task${saved !== 1 ? 's' : ''} saved, ${errors} failed. Check console for details.`;
    appendAIMessage('ai', summary);
    aiHistory.push({ role: 'assistant', content: `Added ${saved} tasks successfully.` });
    aiPendingTasks = [];
};

window.cancelAITasks = function() {
    const wrap = document.getElementById('ai-task-preview-wrap');
    if (wrap) wrap.remove();
    aiPendingTasks = [];
    appendAIMessage('ai', 'Cancelled. Want to try a different goal or adjust the plan?');
};


// ═══════════════════════════════════════════════════════════════════════
// RECOVERY EMAIL & VERIFICATION
// ═══════════════════════════════════════════════════════════════════════

// Show post-signup popup
function showVerifyPopup() {
    document.getElementById('verifyPopupOverlay').classList.add('show');
}
window.closeVerifyPopup = function() {
    document.getElementById('verifyPopupOverlay').classList.remove('show');
};
window.goToEmailVerify = function() {
    closeVerifyPopup();
    openProfile();
    // Auto-open recovery email subform
    setTimeout(() => toggleSubform('recoveryEmailForm'), 300);
};

// Save recovery email to Firebase DB + send verification via EmailJS-free workaround:
// We store the email + a generated OTP, then use a mailto link as fallback.
// Actually we use Firebase's own sendEmailVerification on a temp secondary approach —
// Simplest free method: store email in DB, send OTP via a free email API (emailjs.com)
// For now: store email + mark unverified, show OTP input after user clicks verify link.

window.saveRecoveryEmail = async function() {
    const email  = document.getElementById('recoveryEmailInput').value.trim();
    const errEl  = document.getElementById('reErr');
    const okEl   = document.getElementById('reOk');
    errEl.style.display = 'none';
    okEl.style.display  = 'none';

    if (!email || !email.includes('@')) {
        errEl.textContent = 'Please enter a valid email address.';
        errEl.style.display = 'block'; return;
    }

    // Show loading state
    const saveBtn = document.querySelector('#recoveryEmailForm .profile-subform-btn');
    if (saveBtn) { saveBtn.textContent = 'Sending…'; saveBtn.disabled = true; }

    try {
        await callFn('requestRecoveryOtp', { email });

        if (saveBtn) { saveBtn.textContent = 'Save & Send Verification'; saveBtn.disabled = false; }
        okEl.innerHTML = `✅ OTP sent to <strong>${email}</strong>. Check your inbox.`;
        okEl.style.display = 'block';

        // Inject OTP verify UI below the button
        let otpDiv = document.getElementById('otpVerifySection');
        if (!otpDiv) {
            otpDiv = document.createElement('div');
            otpDiv.id = 'otpVerifySection';
            otpDiv.style.cssText = 'margin-top:10px;';
            document.getElementById('recoveryEmailForm').appendChild(otpDiv);
        }
        otpDiv.innerHTML = `
            <input type="text" id="otpInput" placeholder="Enter 6-digit OTP"
                style="width:100%;padding:10px;border:1px solid var(--border);border-radius:10px;
                background:var(--bg-main);color:var(--text);font-family:inherit;font-size:14px;
                letter-spacing:3px;text-align:center;outline:none;box-sizing:border-box;">
            <button onclick="verifyOTP()" style="margin-top:8px;width:100%;padding:10px;
                background:var(--primary);color:#fff;border:none;border-radius:10px;
                font-family:inherit;font-weight:600;cursor:pointer;">Verify OTP</button>
            <div id="otpErr" style="font-size:12px;color:var(--overdue);margin-top:6px;display:none;"></div>`;

    } catch(e) {
        console.error('saveRecoveryEmail error:', e);
        if (saveBtn) { saveBtn.textContent = 'Save & Send Verification'; saveBtn.disabled = false; }
        errEl.textContent = e.message || 'Something went wrong. Check console.';
        errEl.style.display = 'block';
    }
};

window.verifyOTP = async function() {
    const entered = document.getElementById('otpInput').value.trim();
    const otpErr  = document.getElementById('otpErr');
    otpErr.style.display = 'none';

    if (!entered) { otpErr.textContent = 'Enter the OTP.'; otpErr.style.display = 'block'; return; }

    try {
        const data = await callFn('verifyRecoveryOtp', { otp: entered });

        // Update UI
        document.getElementById('otpVerifySection').innerHTML =
            '<div style="color:var(--primary);font-weight:600;font-size:13px;">✅ Email verified successfully!</div>';
        updateRecoveryEmailBadge(data.email, true);

    } catch(e) {
        otpErr.textContent = e.message; otpErr.style.display = 'block';
    }
};

function updateRecoveryEmailBadge(email, verified) {
    const badge  = document.getElementById('recoveryEmailBadge');
    const sub    = document.getElementById('recoveryEmailSub');
    const input  = document.getElementById('recoveryEmailInput');
    if (badge) badge.innerHTML = verified
        ? '<span class="verified-badge">✓ Verified</span>'
        : '<span class="unverified-badge">! Unverified</span>';
    if (sub)   sub.textContent = email || 'Add email for forgot password';
    if (input) input.value     = email || '';
}

// Called from populateProfileUI to load recovery email badge
function loadRecoveryEmailBadge() {
    if (!currentUserId) return;
    onValue(ref(db, `users/${currentUserId}/recoveryEmail`), async (snap) => {
        const data = snap.val();
                if (data) {
            updateRecoveryEmailBadge(data.email, data.verified);
        } else {
            console.log('[RecoveryEmail] No recovery email in DB yet');
        }
    }, { onlyOnce: true });
}

