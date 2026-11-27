function () {
    const STORAGE_KEY = "freelance_calc_progress_v1";
    const FIREBASE_VERSION = "12.18.0";

    function createDefaultProgress() {
        return {
            calculator: {
                name: "",
                service: "Website Design",
                hours: "",
                updatedAt: 0
            },
            history: [],
            sponsorDraft: {
                package: "banner",
                billing: "monthly",
                company: "",
                email: "",
                website: "",
                notes: "",
                updatedAt: 0
            }
        };
    }

    function sanitizeProgress(raw) {
        const base = createDefaultProgress();
        if (!raw || typeof raw !== "object") return base;

        if (raw.calculator && typeof raw.calculator === "object") {
            base.calculator = {
                name: typeof raw.calculator.name === "string" ? raw.calculator.name : "",
                service: typeof raw.calculator.service === "string" ? raw.calculator.service : "Website Design",
                hours: raw.calculator.hours !== undefined && raw.calculator.hours !== null ? String(raw.calculator.hours) : "",
                updatedAt: Number(raw.calculator.updatedAt) || 0
            };
        }

        if (Array.isArray(raw.history)) {
            base.history = raw.history
                .filter((item) => item && typeof item === "object" && Number.isFinite(Number(item.hours)) && Number.isFinite(Number(item.earnings)))
                .slice(0, 50)
                .map((item) => ({
                    id: String(item.id || `${item.createdAt || Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
                    createdAt: Number(item.createdAt) || Date.now(),
                    name: typeof item.name === "string" ? item.name : "",
                    service: typeof item.service === "string" ? item.service : "Website Design",
                    hours: Number(item.hours),
                    earnings: Number(item.earnings)
                }));
        }

        if (raw.sponsorDraft && typeof raw.sponsorDraft === "object") {
            base.sponsorDraft = {
                package: ["banner", "spotlight", "title"].includes(raw.sponsorDraft.package) ? raw.sponsorDraft.package : "banner",
                billing: ["monthly", "yearly"].includes(raw.sponsorDraft.billing) ? raw.sponsorDraft.billing : "monthly",
                company: typeof raw.sponsorDraft.company === "string" ? raw.sponsorDraft.company : "",
                email: typeof raw.sponsorDraft.email === "string" ? raw.sponsorDraft.email : "",
                website: typeof raw.sponsorDraft.website === "string" ? raw.sponsorDraft.website : "",
                notes: typeof raw.sponsorDraft.notes === "string" ? raw.sponsorDraft.notes : "",
                updatedAt: Number(raw.sponsorDraft.updatedAt) || 0
            };
        }

        return base;
    }

    function loadLocal() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            return raw ? sanitizeProgress(JSON.parse(raw)) : createDefaultProgress();
        } catch {
            return createDefaultProgress();
        }
    }

    function saveLocal(progress) {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
        } catch {
            // Ignore storage quota / privacy mode restrictions
        }
    }

    function mergeProgress(localData, cloudData) {
        const local = sanitizeProgress(localData);
        const cloud = sanitizeProgress(cloudData);

        const calculator =
            cloud.calculator.updatedAt >= local.calculator.updatedAt
                ? cloud.calculator
                : local.calculator;

        const sponsorDraft =
            cloud.sponsorDraft.updatedAt >= local.sponsorDraft.updatedAt
                ? cloud.sponsorDraft
                : local.sponsorDraft;

        const seen = new Map();
        [...cloud.history, ...local.history].forEach((entry) => {
            if (!seen.has(entry.id)) {
                seen.set(entry.id, entry);
            }
        });

        const history = Array.from(seen.values())
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, 50);

        return { calculator, history, sponsorDraft };
    }

    function isFirebaseConfigured() {
        const cfg = window.FIREBASE_CONFIG;
        return Boolean(
            cfg &&
            typeof cfg.apiKey === "string" &&
            cfg.apiKey.trim() !== "" &&
            !cfg.apiKey.includes("PASTE_YOUR_") &&
            typeof cfg.projectId === "string" &&
            !cfg.projectId.includes("YOUR_PROJECT_ID")
        );
    }

    let state = loadLocal();
    let currentUser = null;
    let syncStatus = "local"; // "local" | "syncing" | "synced" | "error"
    let firebaseCtx = null;
    let syncTimer = null;
    const listeners = new Set();

    function notify() {
        renderAccountControls();
        listeners.forEach((fn) => {
            try {
                fn(state, currentUser, syncStatus);
            } catch {
                // Ignore listener errors
            }
        });
    }

    function showNotice(message, isError = false) {
        let toast = document.getElementById("account-toast");
        if (!toast) {
            toast = document.createElement("div");
            toast.id = "account-toast";
            toast.className = "account-toast";
            toast.setAttribute("role", "status");
            toast.setAttribute("aria-live", "polite");
            document.body.appendChild(toast);
        }

        toast.textContent = message;
        toast.classList.toggle("is-error", isError);
        toast.classList.add("visible");

        window.clearTimeout(toast.__hideTimer);
        toast.__hideTimer = window.setTimeout(() => {
            toast.classList.remove("visible");
        }, 5200);
    }

    async function initFirebase() {
        if (firebaseCtx) return firebaseCtx;
        if (!isFirebaseConfigured()) return null;
        if (window.location.protocol === "file:") return null;

        const [appMod, authMod, fsMod] = await Promise.all([
            import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app.js`),
            import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-auth.js`),
            import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-firestore.js`)
        ]);

        const app = appMod.initializeApp(window.FIREBASE_CONFIG);
        const auth = authMod.getAuth(app);
        const db = fsMod.getFirestore(app);
        const provider = new authMod.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: "select_account" });

        firebaseCtx = { auth, db, provider, authMod, fsMod };

        authMod.onAuthStateChanged(auth, async (user) => {
            currentUser = user;
            if (!user) {
                syncStatus = "local";
                notify();
                return;
            }

            syncStatus = "syncing";
            notify();

            try {
                const userRef = fsMod.doc(db, "users", user.uid);
                const snap = await fsMod.getDoc(userRef);

                if (snap.exists()) {
                    state = mergeProgress(state, snap.data());
                }

                saveLocal(state);
                await fsMod.setDoc(
                    userRef,
                    {
                        email: user.email || "",
                        displayName: user.displayName || "",
                        calculator: state.calculator,
                        history: state.history,
                        sponsorDraft: state.sponsorDraft,
                        lastSyncedAt: fsMod.serverTimestamp()
                    },
                    { merge: true }
                );

                syncStatus = "synced";
                notify();
            } catch (err) {
                console.error("Cloud sync error:", err);
                syncStatus = "error";
                notify();
                showNotice("Signed in, but could not sync with Firestore. Check your Firestore rules.", true);
            }
        });

        return firebaseCtx;
    }

    function scheduleCloudSync() {
        if (!currentUser || !firebaseCtx) return;

        syncStatus = "syncing";
        renderAccountControls();

        window.clearTimeout(syncTimer);
        syncTimer = window.setTimeout(async () => {
            if (!currentUser || !firebaseCtx) return;
            try {
                const { db, fsMod } = firebaseCtx;
                const userRef = fsMod.doc(db, "users", currentUser.uid);
                await fsMod.setDoc(
                    userRef,
                    {
                        email: currentUser.email || "",
                        displayName: currentUser.displayName || "",
                        calculator: state.calculator,
                        history: state.history,
                        sponsorDraft: state.sponsorDraft,
                        lastSyncedAt: fsMod.serverTimestamp()
                    },
                    { merge: true }
                );
                syncStatus = "synced";
                renderAccountControls();
            } catch (err) {
                console.error("Cloud save failed:", err);
                syncStatus = "error";
                renderAccountControls();
            }
        }, 550);
    }

    async function signInWithGoogle() {
        if (window.location.protocol === "file:") {
            showNotice(
                "Google Sign-In requires running on http://localhost or an HTTPS site (not file://). Progress is still saved locally!",
                true
            );
            return;
        }

        if (!isFirebaseConfigured()) {
            showNotice(
                "Add your Firebase config in firebase-config.js to enable Google Sign-In. Local saving is already active!",
                true
            );
            return;
        }

        try {
            const ctx = await initFirebase();
            if (!ctx) return;
            await ctx.authMod.signInWithPopup(ctx.auth, ctx.provider);
            showNotice("Signed in with Google! Your progress is now synced.");
        } catch (err) {
            if (err && err.code === "auth/popup-closed-by-user") return;
            console.error("Google Sign-In error:", err);
            showNotice(`Google Sign-In failed: ${err?.message || "Please try again."}`, true);
        }
    }

    async function signOutGoogle() {
        if (!firebaseCtx) return;
        try {
            await firebaseCtx.authMod.signOut(firebaseCtx.auth);
            showNotice("Signed out. Local browser progress remains saved.");
        } catch (err) {
            console.error("Sign out error:", err);
        }
    }

    function buildGoogleIcon() {
        const svgNS = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(svgNS, "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("width", "16");
        svg.setAttribute("height", "16");
        svg.setAttribute("aria-hidden", "true");

        const paths = [
            ["#4285F4", "M23.745 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-8.97z"],
            ["#34A853", "M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"],
            ["#FBBC05", "M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"],
            ["#EA4335", "M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"]
        ];

        paths.forEach(([fill, d]) => {
            const path = document.createElementNS(svgNS, "path");
            path.setAttribute("fill", fill);
            path.setAttribute("d", d);
            svg.appendChild(path);
        });

        return svg;
    }

    function renderAccountControls() {
        const container = document.getElementById("account-controls");
        if (!container) return;

        container.textContent = "";

        if (currentUser) {
            const chip = document.createElement("div");
            chip.className = "account-user-chip";

            if (currentUser.photoURL) {
                const img = document.createElement("img");
                img.className = "account-avatar";
                img.src = currentUser.photoURL;
                img.alt = "";
                img.referrerPolicy = "no-referrer";
                chip.appendChild(img);
            }

            const nameSpan = document.createElement("span");
            nameSpan.className = "account-name";
            nameSpan.textContent = currentUser.displayName || currentUser.email || "Google User";
            chip.appendChild(nameSpan);

            const statusBadge = document.createElement("span");
            statusBadge.className = `sync-badge sync-${syncStatus}`;
            statusBadge.textContent =
                syncStatus === "syncing"
                    ? "Syncing..."
                    : syncStatus === "error"
                        ? "Sync error"
                        : "☁️ Synced";
            chip.appendChild(statusBadge);

            const signOutBtn = document.createElement("button");
            signOutBtn.type = "button";
            signOutBtn.className = "account-signout-btn";
            signOutBtn.textContent = "Sign out";
            signOutBtn.addEventListener("click", signOutGoogle);
            chip.appendChild(signOutBtn);

            container.appendChild(chip);
        } else {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "google-signin-btn";
            btn.appendChild(buildGoogleIcon());

            const label = document.createElement("span");
            label.textContent = "Sign in with Google";
            btn.appendChild(label);

            btn.addEventListener("click", signInWithGoogle);
            container.appendChild(btn);
        }
    }

    window.AccountSync = {
        getState() {
            return state;
        },
        getUser() {
            return currentUser;
        },
        getSyncStatus() {
            return syncStatus;
        },
        subscribe(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        saveCalculatorFields(fields) {
            state.calculator = {
                ...state.calculator,
                ...fields,
                updatedAt: Date.now()
            };
            saveLocal(state);
            scheduleCloudSync();
        },
        recordCalculation({ name, service, hours, earnings }) {
            state.calculator = {
                name: name || "",
                service: service || "Website Design",
                hours: String(hours),
                updatedAt: Date.now()
            };

            const latest = state.history[0];
            const isDuplicateLatest =
                latest &&
                latest.name === state.calculator.name &&
                latest.service === state.calculator.service &&
                Number(latest.hours) === Number(hours) &&
                Number(latest.earnings) === Number(earnings);

            if (!isDuplicateLatest) {
                state.history.unshift({
                    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
                    createdAt: Date.now(),
                    name: state.calculator.name,
                    service: state.calculator.service,
                    hours: Number(hours),
                    earnings: Number(earnings)
                });
                state.history = state.history.slice(0, 50);
            }

            saveLocal(state);
            notify();
            scheduleCloudSync();
        },
        deleteHistoryItem(id) {
            state.history = state.history.filter((item) => item.id !== id);
            saveLocal(state);
            notify();
            scheduleCloudSync();
        },
        clearHistory() {
            state.history = [];
            saveLocal(state);
            notify();
            scheduleCloudSync();
        },
        saveSponsorDraft(fields) {
            state.sponsorDraft = {
                ...state.sponsorDraft,
                ...fields,
                updatedAt: Date.now()
            };
            saveLocal(state);
            scheduleCloudSync();
        },
        signInWithGoogle,
        signOutGoogle
    };

    renderAccountControls();
    initFirebase().catch((err) => console.error("Firebase init failed:", err));
})();