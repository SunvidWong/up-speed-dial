// Up Speed Dial — a new speed dial / new-tab plugin
// Based on Yet Another Speed Dial, copyright 2019 dev@conceptualspace.net (MIT)
// absolutely no warranty is expressed or implied

import { encryptJson, decryptJson, isEncryptedEnvelope } from './shared/backup-crypto.mjs';

'use strict';

const THUMBNAIL_CANDIDATES_KEY_PREFIX = 'thumbnailCandidates:';
// storage key holding the id of a bookmarks folder adopted as the speed dial root
const SPEED_DIAL_FOLDER_KEY = 'speedDialFolderId';
const SPEED_DIAL_FOLDER_TITLE = 'Up Speed Dial';

// guard: bookmark events triggered by our own sync/restore must not re-enter handlers
let isApplyingSync = false;
let syncInFlight = null;

function isBookmarkFolder(node) {
    return !!node && !node.url && node.type !== 'separator';
}

function getThumbnailCandidatesKey(url) {
    return `${THUMBNAIL_CANDIDATES_KEY_PREFIX}${url}`;
}

function getThumbnailStorageKeys(url) {
    return [url, getThumbnailCandidatesKey(url)];
}

function getSelectedThumbnail(storedData) {
    if (!storedData) return null;
    if (storedData.thumbnail) return storedData.thumbnail;

    const thumbIndex = Number.isInteger(storedData.thumbIndex) ? storedData.thumbIndex : 0;
    return storedData.thumbnails?.[thumbIndex] || null;
}

function buildThumbnailStorageUpdate(url, images, bgColor) {
    const thumbnails = [...new Set(images.flat().filter(image => typeof image === 'string' && image))];
    if (!thumbnails.length) return null;

    return {
        [url]: {
            thumbnail: thumbnails[0],
            bgColor
        },
        [getThumbnailCandidatesKey(url)]: {
            thumbnails: thumbnails.slice(1)
        }
    };
}


// EVENT LISTENERS //

// firefox triggers 'moved' for bookmarks saved to different folder than default
// firefox triggers 'changed' for bookmarks created manually todo: confirm
// chrome triggers 'created' for bookmarks created manually in bookmark mgr
chrome.bookmarks.onMoved.addListener(handleBookmarkChanged);
chrome.bookmarks.onChanged.addListener(handleBookmarkChanged);
chrome.bookmarks.onCreated.addListener(handleBookmarkChanged);
chrome.bookmarks.onRemoved.addListener(handleBookmarkRemoved);

chrome.action.onClicked.addListener(handleBrowserAction);
chrome.contextMenus.onClicked.addListener(handleContextMenuClick);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
	// keep the message channel open so async handlers can call sendResponse later
	handleMessages(message, sender, sendResponse);
	return true;
});
chrome.runtime.onInstalled.addListener(handleInstalled);
chrome.alarms.onAlarm.addListener(handleAlarm);

// Add tab listeners for Opera and browsers that don't support chrome_url_overrides
if (isOpera()) { chrome.tabs.onCreated.addListener(handleTabCreated); }


// EVENT HANDLERS //

async function handleMessages(message, sender, sendResponse) {
	// Return early if this message isn't meant for the worker
	if (message.target !== 'background') {
	  return;
	}
  
	// Dispatch the message to an appropriate handler.
	switch (message.type) {
		case 'refreshThumbs':
			handleManualRefresh(message.data);
			break;
		case 'refreshAllThumbs':
			handleRefreshAll(message.data);
			break;
		case 'saveThumbnails':
			handleOffscreenFetchDone(message.data, message.forcePageReload);
			break;
		case 'toggleBookmarkCreatedListener':
			toggleBookmarkCreatedListener(message.data);
			break;
		// capture a live screenshot of a dial's page (FVD-style thumbnail)
		case 'captureScreenshot':
			captureDialScreenshot(message.data).then(r => respond(sendResponse, r));
			break;
		// create-dial flow: force a live page screenshot as the new dial's thumbnail
		case 'captureScreenshotForDial':
			captureScreenshotForDial(message.data).then(r => respond(sendResponse, r));
			break;
		// --- Google Drive sync / backup v2 (Google services only) ---
		case 'syncNow':
			syncNow().then(r => respond(sendResponse, r));
			break;
		case 'setAutoBackup':
			setAutoBackup(message.data).then(r => respond(sendResponse, r));
			break;
		case 'connectDrive':
			connectDrive(message.data).then(r => respond(sendResponse, r));
			break;
		case 'disconnectDrive':
			disconnectDrive().then(r => respond(sendResponse, r));
			break;
		case 'getSyncStatus':
			getSyncStatus().then(r => respond(sendResponse, r));
			break;
		case 'setDeviceName':
			setDeviceName(message.data).then(r => respond(sendResponse, r));
			break;
		case 'listBackupVersions':
			listBackupVersions().then(r => respond(sendResponse, r));
			break;
		case 'restoreVersion':
			restoreVersion(message.data).then(r => respond(sendResponse, r));
			break;
		case 'downloadBackupVersion':
			downloadBackupVersion(message.data).then(r => respond(sendResponse, r));
			break;
		case 'deleteBackupVersion':
			deleteBackupVersion(message.data).then(r => respond(sendResponse, r));
			break;
		case 'undoLastRestore':
			undoLastRestore().then(r => respond(sendResponse, r));
			break;
		// --- wallpaper rotation (open-source Picsum) ---
		case 'setWallpaperSource':
			setWallpaperSource(message.data).then(r => respond(sendResponse, r));
			break;
		case 'setWallpaperRotate':
			setWallpaperRotate(message.data).then(r => respond(sendResponse, r));
			break;
		case 'rotateWallpaperNow':
			rotateWallpaperNow(message.data).then(r => respond(sendResponse, r));
			break;
		case 'setWallpaperKeys':
			setWallpaperKeys(message.data).then(r => respond(sendResponse, r));
			break;
		case 'toggleWallpaperFavorite':
			toggleWallpaperFavorite(message.data).then(r => respond(sendResponse, r));
			break;
		case 'getWallpaperLibrary':
			getWallpaperLibrary().then(r => respond(sendResponse, r));
			break;
		case 'setWallpaperFromLibrary':
			setWallpaperFromLibrary(message.data).then(r => respond(sendResponse, r));
			break;
		default:
			console.warn(`Unexpected message type received: '${message.type}'.`);
			break;
	}
}

// respond helper: no-op when the sender has already gone away
function respond(sendResponse, value) {
	if (typeof sendResponse === 'function') {
		try { sendResponse(value); } catch (err) { /* channel closed */ }
	}
}

async function handleBookmarkChanged(id, info) {
	if (isApplyingSync) return;
	// bookmark was just reordered; noop
	if (info && !info.url && !info.title && info.parentId === info.oldParentId) {
		return
	}

	// schedule a debounced auto-backup after user-driven bookmark changes
	scheduleAutoBackupAfterEdits();

	// info may only contain "changed" info -- 
	// ex. it may not contain url for moves, just old and new folder ids
    // so we always "get" the bookmark to access all its info
    const bookmark = await chrome.bookmarks.get(id)

    // todo: filter changes that arent in the speed dial or subfolder, like moving site out of speed dial
    // todo: debounce the message to any open tabs to rerender or debounce render side?

    if (bookmark[0].url) {
    	const bookmarkUrl = bookmark[0].url
		const bookmarkId = bookmark[0].id
		const parentId = bookmark[0].parentId
    	if (bookmarkUrl !== "data:" && bookmarkUrl !== "about:blank") {
    		const bookmarkData = await chrome.storage.local.get(bookmarkUrl)
    		if (bookmarkData[bookmarkUrl]) {
    			// a pre-existing bookmark is being modified; dont fetch new thumbnails
                refreshOpen(bookmarkId, {
                    bookmark: { id: bookmarkId, parentId, url: bookmarkUrl, title: bookmark[0].title }
                });
    		} else {
    			// new bookmark needs images
    			getThumbnails(bookmarkUrl, bookmarkId, parentId, {forcePageReload: true});
    		}
    	}
    } else {
    	// folder
    	if (bookmark[0].title === "New Folder") {
    		// firefox creates a placeholder for the folder when created via bookmark manager
            return
    	} else if (info && info.title && Object.keys(info).length === 1) {
	        // folder is just being renamed
			//refreshOpen()
			reloadFolders()
	        return
        } else {
        	// folderIds.push(id); todo: chrome.storage.local.set({ folderIds });
        	// new folder
        	// recurse through the folder and get thumbnails
        	const children = await chrome.bookmarks.getChildren(id);
        	if (children.length) {
        		for (let child of children) {
        			handleBookmarkChanged(child.id)
        		}
        	}
            reloadFolders()
        }
    }
}

async function handleBookmarkRemoved(id, info) {
	if (isApplyingSync) return;
	scheduleAutoBackupAfterEdits();
	if (info.node.url) {
		// remove the thumbnail from local storage if no other bookmarks share this URL
		const others = await chrome.bookmarks.search({ url: info.node.url });
		if (others.length === 0) {
            await chrome.storage.local.remove(getThumbnailStorageKeys(info.node.url)).catch((err) => {
				console.log(err)
			});
		}
        if (await isFolderInSpeedDial(info.parentId)) {
            refreshOpen(id);
        }
	} else {
		const stored = await chrome.storage.local.get(SPEED_DIAL_FOLDER_KEY);
		const adoptedId = stored[SPEED_DIAL_FOLDER_KEY];

		if (adoptedId) {
			// onRemoved only fires for the top of the subtree, so the adopted root may
			// have gone as a descendant of info.node rather than as info.node itself
			const [node] = await chrome.bookmarks.get(adoptedId).catch(() => []);
			if (!isBookmarkFolder(node)) {
				// resolve a replacement root before tabs observe the key removal, so they dont each create one
				await getSpeedDialFolderId();
				return;
			}
		}

		if (info.node.title !== "New Folder") {
			reloadFolders()
		}
	}
}

function handleContextMenuClick(info, tab) {
	if (info.menuItemId === 'addToSpeedDial') {
        createBookmarkFromContextMenu(tab)
    } else if (info.menuItemId === 'refreshAsScreenshot') {
        refreshAsScreenshot(tab);
    }
}

// FVD-style "refresh as screenshot": re-capture the current page as the primary
// thumbnail for any speed-dial bookmark pointing at it. Falls back to Open Graph.
async function refreshAsScreenshot(tab) {
    if (!tab || !tab.url) return;
    const bookmarks = await chrome.bookmarks.search({ url: tab.url }).catch(() => []);
    for (const bm of bookmarks) {
        if (await isFolderInSpeedDial(bm.parentId).catch(() => false)) {
            await chrome.storage.local.remove(getThumbnailStorageKeys(tab.url)).catch(() => {});
            await getThumbnails(tab.url, bm.id, bm.parentId, { forceScreenshot: true, forcePageReload: false, screenshotPrimary: true });
            break;
        }
    }
}

function handleBrowserAction(tab) {
	// if tab is a web page bookmark it to speed dial
	if (tab.url && (tab.url.startsWith('https://') || tab.url.startsWith('http://') || tab.url.startsWith('file://') || tab.url.startsWith('chrome://'))) {
		createBookmarkFromContextMenu(tab);
		chrome.action.setBadgeText({text:"✔", tabId:tab.id})
		chrome.action.setBadgeBackgroundColor({ color: '#13ac4e' }); // Green color
	} else {
		
	}
}


// MESSAGE HANDLERS //

// Function to enable or disable the bookmarks.onCreated listener
function toggleBookmarkCreatedListener(data) {
    if (data.enable) {
        chrome.bookmarks.onCreated.addListener(handleBookmarkChanged);
    } else {
        chrome.bookmarks.onCreated.removeListener(handleBookmarkChanged);
    }
}

async function handleOffscreenFetchDone(data, forcePageReload) {
	//console.log(data);
	saveThumbnails(data.url, data.id, data.parentId, data.thumbs, data.bgColor, forcePageReload, data.title);
}

async function handleManualRefresh(data) {
    if (data.url && (data.url.startsWith('https://') || data.url.startsWith('http://') || data.url.startsWith('file://') || data.url.startsWith('chrome://'))) {
        await chrome.storage.local.remove(getThumbnailStorageKeys(data.url));
        await getThumbnails(data.url, data.id, data.parentId, {forceScreenshot: true, forcePageReload: false});
    }
}

// FVD-style screenshot: capture a live rendering of a dial's URL in a hidden popup
async function captureDialScreenshot(data = {}) {
    const url = data.url;
    if (!url || !(url.startsWith('https://') || url.startsWith('http://') || url.startsWith('file://') || url.startsWith('chrome://'))) {
        return { ok: false, error: 'unsupported-url' };
    }
    try {
        const screenshot = await capturePopupScreenshot(url);
        if (screenshot) return { ok: true, screenshot };
        // no screenshot: fall back to the Open Graph capture so the tile still gets an icon
        if (data.id) {
            await getThumbnails(url, data.id, data.parentId, { forcePageReload: false });
        }
        return { ok: false, error: 'no-screenshot', fallback: true };
    } catch (err) {
        if (data.id) {
            await getThumbnails(url, data.id, data.parentId, { forcePageReload: false }).catch(() => {});
        }
        return { ok: false, error: String(err.message || err), fallback: true };
    }
}

// create-dial flow: capture + persist a real page screenshot as the thumbnail,
// reusing the same manual-refresh screenshot path (popup capture → offscreen
// resize → saveThumbnails → refresh the open new-tab page).
async function captureScreenshotForDial(data = {}) {
    const { url, id, parentId } = data;
    if (!url || !id) return { ok: false, error: 'missing url or id' };
    if (!(url.startsWith('https://') || url.startsWith('http://') || url.startsWith('file://') || url.startsWith('chrome://'))) {
        return { ok: false, error: 'unsupported-url' };
    }
    try {
        // clear any auto-fetched Open Graph thumbnail so the screenshot becomes canonical
        await chrome.storage.local.remove(getThumbnailStorageKeys(url));
        await getThumbnails(url, id, parentId, { forceScreenshot: true, forcePageReload: true, screenshotPrimary: true });
        return { ok: true };
    } catch (err) {
        // screenshot failed: fall back to the normal Open Graph capture path
        try {
            await getThumbnails(url, id, parentId, { forcePageReload: true });
            return { ok: true, fallback: true };
        } catch (fallbackErr) {
            return { ok: false, error: String(fallbackErr.message || fallbackErr) };
        }
    }
}

const capturePopupScreenshot = (url) => {
    // Opens the page in a small popup, waits for it to render, focuses the popup
    // (captureVisibleTab needs a focused/visible window on modern Chrome/macOS),
    // then retries the capture a few times before giving up.
    return new Promise((resolve) => {
        let finished = false;
        let popupId = null;
        let tabId = null;
        let loadingInterval = null;
        let timeout = null;

        const cleanup = (result = null) => {
            if (finished) return;
            finished = true;
            if (loadingInterval) clearInterval(loadingInterval);
            if (timeout) clearTimeout(timeout);
            if (popupId != null) {
                chrome.windows.remove(popupId).catch(() => {});
            }
            resolve(result);
        };

        timeout = setTimeout(() => cleanup(null), 20000);

        chrome.windows.create({
            url: url,
            focused: false,
            width: 1280,
            height: 720,
            type: 'popup'
        }).then((popup) => {
            popupId = popup.id;
            if (!popup.tabs || !popup.tabs.length) {
                return cleanup(null);
            }
            tabId = popup.tabs[0].id;

            chrome.tabs.update(tabId, { muted: true, active: true }).catch(() => {});

            let pageLoaded = false;
            loadingInterval = setInterval(async () => {
                if (finished || pageLoaded) return;
                try {
                    const tab = await chrome.tabs.get(tabId);
                    if (tab.status !== 'complete') return;
                    pageLoaded = true;
                    clearInterval(loadingInterval);

                    // let the page paint, then bring the popup to the front
                    setTimeout(async () => {
                        if (finished) return;
                        try {
                            await chrome.windows.update(popupId, { focused: true }).catch(() => {});
                            await new Promise(r => setTimeout(r, 350));

                            let shot = null;
                            for (let attempt = 0; attempt < 3 && !shot && !finished; attempt++) {
                                try {
                                    await chrome.tabs.update(tabId, { active: true }).catch(() => {});
                                    shot = await chrome.tabs.captureVisibleTab(popupId);
                                } catch (err) {
                                    console.log('Error capturing screenshot (attempt ' + attempt + '):', err && err.message || err);
                                    await new Promise(r => setTimeout(r, 400));
                                }
                            }
                            cleanup(shot);
                        } catch (err) {
                            console.log('Error capturing screenshot:', err && err.message || err);
                            cleanup(null);
                        }
                    }, 1800);
                } catch (err) {
                    // tab closed / navigated away
                    cleanup(null);
                }
            }, 150);
        }).catch((err) => {
            console.log('Error creating screenshot popup:', err && err.message || err);
            cleanup(null);
        });
    });
}

async function handleRefreshAll(data) {
    async function refreshBatch(bookmarks, index = 0, retries = 2) {
        const batchSize = data.batchSize || 200;
        const delay = 10000;
        const batch = bookmarks.slice(index, index + batchSize);
    
        if (batch.length) {
            try {
                await Promise.all(batch.map(bookmark => getThumbnails(bookmark.url, bookmark.id, bookmark.parentId, { quickRefresh: true })));
                // todo show progress in UI
                // todo: we might need to refactor this to promises or timers so the worker doesnt kill the process with a batch scheduled
                setTimeout(() => refreshBatch(bookmarks, index + batchSize, retries), delay);
            } catch (err) {
                console.log(err);
                if (retries > 0) {
                    //console.log(`Retrying batch at index ${index}...`);
                    setTimeout(() => refreshBatch(bookmarks, index, retries - 1), delay);
                } else {
                    //console.log(`Failed to refresh batch at index ${index} after multiple attempts.`);
                    setTimeout(() => refreshBatch(bookmarks, index + batchSize, retries), delay);
                }
            }
        } else {
            //refreshOpen(); // not needed here it happens when thumbnails are saved
        }
    }

    refreshBatch(data.bookmarks);
}

async function captureMissingSpeedDialThumbnails() {
    const folderId = await getSpeedDialFolderId();
    const [root] = await chrome.bookmarks.getSubTree(folderId).catch(() => []);
    if (!root) return;
    const dials = [];
    const seenUrls = new Set();

    (function collect(children) {
        for (const child of children || []) {
            if (child.url) {
                if (isSupportedUrl(child.url) && !seenUrls.has(child.url)) {
                    seenUrls.add(child.url);
                    dials.push({ url: child.url, id: child.id, parentId: child.parentId });
                }
            } else {
                collect(child.children);
            }
        }
    })(root?.children || []);

    if (!dials.length) return;

    const stored = await chrome.storage.local.get(dials.map(dial => dial.url));
    const missing = dials.filter(dial => !getSelectedThumbnail(stored[dial.url]));
    if (missing.length) {
        // this covers the whole tree rather than one folder, so spread the load out more
        handleRefreshAll({ bookmarks: missing, batchSize: 100 });
    }
}

function isSupportedUrl(url) {
    return url.startsWith('https://') || url.startsWith('http://') || url.startsWith('file://') || url.startsWith('chrome://');
}

async function getSpeedDialFolderId() {
	// a folder adopted via the folder picker takes precedence over the default one
	const stored = await chrome.storage.local.get(SPEED_DIAL_FOLDER_KEY);
	const adoptedId = stored[SPEED_DIAL_FOLDER_KEY];

	if (adoptedId) {
		const [node] = await chrome.bookmarks.get(adoptedId).catch(() => []);
        if (isBookmarkFolder(node)) {
			return adoptedId;
		}
	}

	// Fresh profiles always start with a brand-new empty folder. Never adopt an
	// existing bookmarks folder by name (it may be owned by another extension or
	// synced from another device with personal dials).
	const created = await chrome.bookmarks.create({ title: SPEED_DIAL_FOLDER_TITLE });
	await chrome.storage.local.set({ [SPEED_DIAL_FOLDER_KEY]: created.id });

	return created.id;
}

async function isFolderInSpeedDial(folderId) {
    const speedDialId = await getSpeedDialFolderId();
    let currentId = folderId;

    while (currentId) {
        if (currentId === speedDialId) return true;

        const [folder] = await chrome.bookmarks.get(currentId).catch(() => []);
        currentId = folder?.parentId;
    }

    return false;
}

async function createBookmarkFromContextMenu(tab) {
	// get the speed dial folder id
	const speedDialId = await getSpeedDialFolderId();

    // check for doopz
	if (speedDialId) {
		let match = false;
		chrome.bookmarks.getSubTree(speedDialId).then(node => {
			for (const bookmark of node[0].children) {
				if (tab.url === bookmark.url) {
					match = true;
					break;
				}
			}
			if (!match) {
				chrome.bookmarks.create({
					parentId: speedDialId,
					title: tab.title,
					url: tab.url
				})
			}
		});
	}
}


// LIFECYCLE METHODS //

function isPreviousVersion(a, b) {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const na = pa[i] || 0;
        const nb = pb[i] || 0;
        if (na !== nb) return na < nb;
    }
    return false;
}

async function handleInstalled(details) {
    if (details.reason === "install") {
        // set uninstall URL
        chrome.runtime.setUninstallURL("https://github.com/SunvidWong/up-speed-dial");
        // a synced speed dial folder may already exist; its dials have no thumbnails on this device yet
        captureMissingSpeedDialThumbnails().catch(err => console.log(err));
    } else if (details.reason === 'update') {
        // perform any migrations here...
        await runMigrations(details.previousVersion);

        // manually specify the version to show release notes for
        if (isPreviousVersion(details.previousVersion, '3.15.0')) {
            // Check if user wants to see release notes
            try {
                const result = await chrome.storage.local.get('showReleaseNotes');
                // Default to true if setting doesn't exist (first time users)
                const shouldShowReleaseNotes = result.showReleaseNotes !== false;
                
                if (shouldShowReleaseNotes) {
                    const url = chrome.runtime.getURL("updated.html");
                    chrome.tabs.create({ url });
                }
            } catch (error) {
                console.error('Error checking showReleaseNotes setting:', error);
                // Default behavior: show the page if there's an error
                const url = chrome.runtime.getURL("updated.html");
                chrome.tabs.create({ url });
            }
        }
    }

    try {
        // remove existing menus to avoid issues with previous versions
        await chrome.contextMenus.removeAll();

        // create context menu
         chrome.contextMenus.create({
            title: "Add to Speed Dial",
            contexts: ["page"],
            documentUrlPatterns: ["https://*/*", "http://*/*", "file://*/*", "chrome://*/*"],
            id: "addToSpeedDial",
        });

        chrome.contextMenus.create({
            title: "Refresh as Screenshot",
            contexts: ["page"],
            documentUrlPatterns: ["https://*/*", "http://*/*", "file://*/*"],
            id: "refreshAsScreenshot",
        });
    } catch (error) {
        console.log("Error managing context menus:", error.message);
    }

    // schedule recurring work: auto-backup + wallpaper rotation + startup sync pull
    try {
        await setupBackgroundSchedules();
    } catch (error) {
        console.log("Error setting up background schedules:", error.message);
    }
}

// debounced auto-backup: fires once after a burst of bookmark edits settles
let autoBackupDebounceTimer = null;
function scheduleAutoBackupAfterEdits() {
    clearTimeout(autoBackupDebounceTimer);
    autoBackupDebounceTimer = setTimeout(() => {
        autoBackupDebounceTimer = null;
        maybeRunAutoSync();
    }, 30000);
}


// MIGRATION FUNCTIONS //

async function runMigrations(previousVersion) {
    if (isPreviousVersion(previousVersion, '3.11')) {
        await migrateDialSizes();
    }
}

async function migrateDialSizes() {
    try {
        const result = await chrome.storage.local.get('settings');

         if (result.settings && result.settings.migrationVersion && 
            !isPreviousVersion(result.settings.migrationVersion, '3.11.0')) {
            return;
        }
        
        if (result.settings && result.settings.dialSize) {
            const dialSizeMigrationMap = {
                'xxx-small': 'xx-small',
                'xx-small': 'x-small',
                'x-small': 'small',
                'small': 'medium',
                'medium': 'large',
                'large': 'x-large',
                'x-large': 'xx-large'
            };
            
            if (dialSizeMigrationMap[result.settings.dialSize]) {
                console.log(`Migrating dial size from '${result.settings.dialSize}' to '${dialSizeMigrationMap[result.settings.dialSize]}' (v3.11.0)`);
                result.settings.dialSize = dialSizeMigrationMap[result.settings.dialSize];
                result.settings.migrationVersion = '3.11.0';
                await chrome.storage.local.set({ settings: result.settings });
            }
        }
    } catch (error) {
        console.error('Error during dial size migration:', error);
    }
}


// THUMBNAIL FUNCTIONS //

async function getThumbnails(url, id, parentId, options = {quickRefresh: false, forceScreenshot: false, forcePageReload: false}) {

	if(!url || !id) {
		console.log("getThumbnails: missing url or id")
		return
	}
    
    let screenshot = null;
    
    if (options.forceScreenshot) {
        // Force popup screenshot for manual refresh
        screenshot = await capturePopupScreenshot(url);
    } else {
        // take screenshot if applicable (current active tab)
        const tabs = await chrome.tabs.query({ windowId: chrome.windows.WINDOW_ID_CURRENT, active: true })
        
        if (tabs && tabs.length && tabs[0].url === url) {
            try {
                screenshot = await chrome.tabs.captureVisibleTab()
            } catch (e) {
                console.log("screenshot error: ", e.message || e)
            }
        }
    }

	// cant parse images from dom in service worker: delegate to offscreen document
	await setupOffscreenDocument('offscreen.html');

	chrome.runtime.sendMessage({
		target: 'offscreen',
		data: {
            url,
			id,
			parentId,
            screenshot,
			quickRefresh: options.quickRefresh,
			forcePageReload: options.forcePageReload,
			screenshotPrimary: options.screenshotPrimary,
        }
	});
}

// dials added from the new tab page are created with the url as their title
function isUrlTitle(title, url) {
	if (!title || title === url) return true;
	try {
		return new URL(title).href === url;
	} catch (err) {
		return false;
	}
}

async function applyPageTitle(id, url, title) {
	const [bookmark] = await chrome.bookmarks.get(id).catch(() => []);
	if (!bookmark || bookmark.url !== url || bookmark.title === title || !isUrlTitle(bookmark.title, url)) return;
	await chrome.bookmarks.update(id, { title }).catch(() => {});
}

async function saveThumbnails(url, id, parentId, images, bgColor, forcePageReload=false, title=null) {
	let stored = images && images.length ? buildThumbnailStorageUpdate(url, images, bgColor) : null;
	if (stored) {
		await chrome.storage.local.set(stored);
	}
	// refresh open new tab page
	if (forcePageReload) {
		// new dial: adopt the page title before the reload so it renders in one pass.
		// runs after the thumbs are stored so the resulting onChanged doesnt refetch
		if (title) {
			await applyPageTitle(id, url, title);
		}
		// we have new sites, reload the page
		refreshOpen(id, { url });
	} else {
		// just update existing images. echo what is stored: a manual refresh that captured
		// nothing has already cleared storage, so a null thumbnail resets the tile
		stored = stored || await chrome.storage.local.get(url);
		chrome.runtime.sendMessage({
			target: 'newtab',
			type: 'thumbBatch',
			data: [{
				id,
				parentId,
				url,
				thumbnail: getSelectedThumbnail(stored[url]),
				bgColor: stored[url]?.bgColor
			}]
		});
	}
}

function refreshOpen(id, extra = {}) {
    chrome.runtime.sendMessage({
		target: 'newtab',
		data: {refresh:true, id, ...extra}
	});
}

function reloadFolders() {
	chrome.runtime.sendMessage({
		target: 'newtab',
		data: {reloadFolders:true}
	});
}


// UTILS

// Handle new tab creation for Opera browser
async function handleTabCreated(tab) {
    if (tab && tab.pendingUrl && tab.pendingUrl.startsWith('chrome://startpageshared/')) {
        chrome.tabs.update(tab.id, { 
            url: chrome.runtime.getURL('index.html') 
        });
    } else if (tab && tab.url && tab.url.startsWith('opera://startpageshared/')) {
        chrome.tabs.update(tab.id, { 
            url: chrome.runtime.getURL('index.html') 
        });
    }
}

function isOpera() {
    // navigator.userAgent.includes('OPR') || navigator.userAgent.includes('Opera/');
    return navigator.userAgent.includes('OPR') || navigator.userAgent.includes('Opera/');
}

// offscreen document setup
let creating; // A global promise to avoid concurrency issues
async function setupOffscreenDocument(path) {
  // Check all windows controlled by the service worker to see if one
  // of them is the offscreen document with the given path
  const offscreenUrl = chrome.runtime.getURL(path);
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [offscreenUrl]
  });

  if (existingContexts.length > 0) {
    return;
  }

  // create offscreen document
  if (creating) {
    await creating;
  } else {
    creating = chrome.offscreen.createDocument({
      url: path,
      reasons: [chrome.offscreen.Reason.DOM_PARSER],
      justification: 'parse document for image tags to use as thumbnail'
    });
    await creating;
    creating = null;
  }
}


// ============================================================================
// SYNC / BACKUP MODULE v2 — Google-only (Drive API v3 + chrome.identity)
// ----------------------------------------------------------------------------
// - 只用 Google 服务：chrome.identity 授权 + 用户自己的 Google Drive（drive.file）
// - 单一同步通道：不再使用 chrome.storage.sync 镜像设置
// - 自动备份版本 + 时间线恢复 + 三模式（智能合并 / 恢复版本 / 上传覆盖）
// - 3-way 合并基于上次同步的 base；冲突默认保留本地并计数
// - 恢复版本会写入新的 Speed Dial 文件夹并把旧数据保留（可撤销）
// ============================================================================

const DRIVE_BACKUP_FOLDER_NAME = 'Up Speed Dial Backups';
const DRIVE_BACKUP_FILE_PREFIX = 'up-speed-dial-backup-';
const LEGACY_DRIVE_BACKUP_FILE_PREFIX = 'yasd-backup-';
const SYNC_SETTINGS_KEY = 'syncSettings';
const LAST_BACKUP_KEY = 'lastBackup';
const WALLPAPER_ROTATE_KEY = 'wallpaperRotate';
const LOCAL_BACKUP_HISTORY_KEY = 'localBackupHistory';
const SYNC_STATE_KEY = 'syncState';             // { lastSyncedAt, fileId, hash, forceUpload }
const SYNC_BASE_KEY = 'syncBase';               // { tree, settings, thumbnails, prefs }
const PRE_RESTORE_KEY = 'preRestoreBackup';     // 上一次恢复前的本地快照
const DEVICE_ID_KEY = 'deviceId';
const DEVICE_NAME_KEY = 'deviceName';
const SNAPSHOT_FORMAT_VERSION = 4;
const MAX_LOCAL_BACKUPS = 10;
const AUTO_SYNC_PERIOD_MINUTES = 15;
const KEEP_DAILY_DAYS = 30;

const SYNC_DEFAULTS = {
    autoSync: false,
    encryptBackups: false,
    backupPassword: '',
    keepBackups: 30,
    // legacy fields kept for backward compatibility of stored config
    autoBackup: false,
    autoBackupIntervalMinutes: 60 * 24,
    driveAuthorized: false,
};

function getNowIso() {
    return new Date().toISOString();
}

function getSyncConfig() {
    return chrome.storage.local.get(SYNC_SETTINGS_KEY)
        .then(stored => {
            const cfg = { ...SYNC_DEFAULTS, ...(stored[SYNC_SETTINGS_KEY] || {}) };
            if (!(Number(cfg.keepBackups) >= 10)) cfg.keepBackups = 30;
            return cfg;
        });
}

async function getSyncState() {
    const stored = await chrome.storage.local.get(SYNC_STATE_KEY);
    return stored[SYNC_STATE_KEY] || {};
}

async function getDeviceId() {
    const stored = await chrome.storage.local.get(DEVICE_ID_KEY);
    if (stored[DEVICE_ID_KEY]) return stored[DEVICE_ID_KEY];
    const id = (typeof crypto.randomUUID === 'function')
        ? crypto.randomUUID()
        : 'dev-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    await chrome.storage.local.set({ [DEVICE_ID_KEY]: id });
    return id;
}

async function getDeviceName() {
    const stored = await chrome.storage.local.get(DEVICE_NAME_KEY);
    const custom = typeof stored[DEVICE_NAME_KEY] === 'string' ? stored[DEVICE_NAME_KEY].trim() : '';
    if (custom) return custom;

    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
    let os = 'Unknown OS';
    if (/Mac OS X|Macintosh/.test(ua)) os = 'macOS';
    else if (/Windows/.test(ua)) os = 'Windows';
    else if (/CrOS/.test(ua)) os = 'ChromeOS';
    else if (/Linux/.test(ua)) os = 'Linux';
    let browser = 'Chrome';
    if (/Edg\//.test(ua)) browser = 'Edge';
    else if (/Firefox\//.test(ua)) browser = 'Firefox';
    else if (/OPR\//.test(ua)) browser = 'Opera';
    return `${os} · ${browser}`;
}

async function setDeviceName(data = {}) {
    const name = String(data.name || '').trim().slice(0, 60);
    if (name) await chrome.storage.local.set({ [DEVICE_NAME_KEY]: name });
    else await chrome.storage.local.remove(DEVICE_NAME_KEY);
    return { ok: true, deviceName: await getDeviceName() };
}

function sanitizeBackupDeviceName(name) {
    return String(name || 'device').normalize('NFKC')
        .replace(/[\\/:*?"<>|\s]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'device';
}

// ---------------------------------------------------------------------------
// pure helpers: stable hash
// ---------------------------------------------------------------------------
function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
    const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

function serializeValue(v) {
    return v === undefined ? '\u0000undefined' : stableStringify(v);
}

function valuesEqual(a, b) {
    return serializeValue(a) === serializeValue(b);
}

async function sha256Hex(text) {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------------------
// snapshot model
// ---------------------------------------------------------------------------
function bookmarkNodeToTree(node) {
    if (!node || node.type === 'separator') return null;
    if (node.url) {
        return { type: 'bookmark', title: node.title || '', url: node.url };
    }
    return {
        type: 'folder',
        title: node.title || '',
        children: (node.children || []).map(bookmarkNodeToTree).filter(Boolean),
    };
}

function collectUrlsFromTree(node, set) {
    if (!node) return;
    if (node.type === 'bookmark') {
        if (node.url) set.add(node.url);
        return;
    }
    for (const child of node.children || []) collectUrlsFromTree(child, set);
}

function countSnapshot(snapshot) {
    let dials = 0, folders = 0;
    const walk = (node) => {
        if (!node) return;
        if (node.type === 'bookmark') { dials++; return; }
        for (const child of node.children || []) {
            if (child.type === 'folder') folders++;
            walk(child);
        }
    };
    walk(snapshot.tree);
    return { dials, folders };
}

function snapshotContent(snapshot) {
    return {
        tree: snapshot.tree || { type: 'folder', title: SPEED_DIAL_FOLDER_TITLE, children: [] },
        settings: snapshot.settings || {},
        thumbnails: snapshot.thumbnails || {},
        prefs: snapshot.prefs || {},
    };
}

async function computeSnapshotHash(snapshot) {
    return sha256Hex(stableStringify(snapshotContent(snapshot)));
}

function normalizeSnapshotObject(snapshot) {
    const out = {
        app: 'up-speed-dial',
        formatVersion: SNAPSHOT_FORMAT_VERSION,
        createdAt: snapshot.createdAt || getNowIso(),
        deviceId: snapshot.deviceId || '',
        deviceName: snapshot.deviceName || '',
        settings: snapshot.settings && typeof snapshot.settings === 'object' ? snapshot.settings : {},
        tree: snapshot.tree && typeof snapshot.tree === 'object' ? snapshot.tree : { type: 'folder', title: SPEED_DIAL_FOLDER_TITLE, children: [] },
        thumbnails: snapshot.thumbnails && typeof snapshot.thumbnails === 'object' ? snapshot.thumbnails : {},
        prefs: snapshot.prefs && typeof snapshot.prefs === 'object' ? snapshot.prefs : {},
    };
    out.counts = countSnapshot(out);
    return out;
}

function convertLegacyYasdToV4(yasd) {
    const folders = Array.isArray(yasd.folders) ? yasd.folders : [];
    const bookmarks = Array.isArray(yasd.bookmarks) ? yasd.bookmarks : [];
    const folderIds = new Set(folders.map(f => String(f.id)));
    const childFolders = new Map();
    const childBookmarks = new Map();

    function push(map, key, val) {
        const k = key === null || key === undefined ? 'ROOT' : String(key);
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(val);
    }
    for (const f of folders) {
        const parentKey = (f.parentFolderid === null || f.parentFolderid === undefined || !folderIds.has(String(f.parentFolderid)))
            ? 'ROOT' : String(f.parentFolderid);
        push(childFolders, parentKey, f);
    }
    for (const b of bookmarks) {
        const fk = b.folderid === null || b.folderid === undefined ? 'ROOT' : String(b.folderid);
        const parentKey = folderIds.has(fk) ? fk : 'ROOT';
        push(childBookmarks, parentKey, b);
    }

    function buildChildren(parentKey) {
        const fs = (childFolders.get(parentKey) || []).slice().sort((a, b) => (a.index || 0) - (b.index || 0));
        const bs = (childBookmarks.get(parentKey) || []).slice().sort((a, b) => (a.index || 0) - (b.index || 0));
        const out = [];
        for (const f of fs) {
            out.push({ type: 'folder', title: f.title || '', children: buildChildren(String(f.id)) });
        }
        for (const b of bs) {
            if (b.url) out.push({ type: 'bookmark', title: b.title || b.url, url: b.url });
        }
        return out;
    }

    const snapshot = {
        app: 'up-speed-dial',
        formatVersion: SNAPSHOT_FORMAT_VERSION,
        createdAt: yasd.exportedAt || getNowIso(),
        settings: yasd.settings || {},
        tree: { type: 'folder', title: SPEED_DIAL_FOLDER_TITLE, children: buildChildren('ROOT') },
        thumbnails: {},
        prefs: {},
    };
    for (const dial of (yasd.dials || [])) {
        const entry = Object.entries(dial)[0];
        if (!entry) continue;
        const [url, data] = entry;
        if (!url || !data) continue;
        const list = Array.isArray(data.thumbnails) ? data.thumbnails : [];
        const selected = data.thumbnails && data.thumbnails[data.thumbIndex || 0] ? data.thumbnails[data.thumbIndex || 0] : (list[0] || null);
        snapshot.thumbnails[url] = {
            thumbnail: selected,
            bgColor: data.bgColor || null,
            candidates: list.filter(t => t && t !== selected),
        };
    }
    return snapshot;
}

async function parseSnapshot(raw) {
    if (!raw || typeof raw !== 'object') throw new Error('invalid backup');
    if (raw.app === 'up-speed-dial' && raw.tree && Number(raw.formatVersion) >= 4) {
        return normalizeSnapshotObject(raw);
    }
    if (raw.yasd) {
        return normalizeSnapshotObject(convertLegacyYasdToV4(raw.yasd));
    }
    throw new Error('unsupported backup format');
}

async function buildLocalSnapshot() {
    const folderId = await getSpeedDialFolderId();
    const [root] = await chrome.bookmarks.getSubTree(folderId).catch(() => []);
    const children = (root?.children || []).map(bookmarkNodeToTree).filter(Boolean);
    const tree = { type: 'folder', title: root?.title || SPEED_DIAL_FOLDER_TITLE, children };
    const items = await chrome.storage.local.get(null);
    const urls = new Set();
    collectUrlsFromTree(tree, urls);
    const thumbnails = {};
    for (const url of urls) {
        const stored = items[url];
        if (!stored) continue;
        const selected = getSelectedThumbnail(stored);
        const candidates = items[getThumbnailCandidatesKey(url)]?.thumbnails || [];
        const entry = {
            thumbnail: selected || null,
            bgColor: stored.bgColor || null,
            candidates: Array.isArray(candidates) ? candidates.filter(t => t && t !== selected) : [],
        };
        if (entry.thumbnail || entry.candidates.length) thumbnails[url] = entry;
    }
    const settings = { ...(items.settings || {}) };
    delete settings.currentFolder;
    delete settings.wallpaperSrc;

    const snapshot = {
        app: 'up-speed-dial',
        formatVersion: SNAPSHOT_FORMAT_VERSION,
        createdAt: getNowIso(),
        deviceId: await getDeviceId(),
        deviceName: await getDeviceName(),
        settings,
        tree,
        thumbnails,
        prefs: { wallpaperRotate: items.wallpaperRotate || null },
    };
    return normalizeSnapshotObject(snapshot);
}

// ---------------------------------------------------------------------------
// 3-way merge (base = last synced content)
// ---------------------------------------------------------------------------
function treeToModel(tree) {
    const bookmarks = new Map(); // url -> { title, path }
    const folders = new Map();   // pathKey -> { path }
    function walk(node, path) {
        for (const child of node.children || []) {
            if (child.type === 'bookmark') {
                if (child.url && !bookmarks.has(child.url)) {
                    bookmarks.set(child.url, { title: child.title || '', path: path.slice() });
                }
            } else if (child.type === 'folder') {
                const p = [...path, child.title || ''];
                const k = JSON.stringify(p);
                if (!folders.has(k)) folders.set(k, { path: p });
                walk(child, p);
            }
        }
    }
    walk(tree, []);
    return { bookmarks, folders };
}

function getChildOrder(tree) {
    const map = new Map();
    function walk(node, path) {
        const parentKey = JSON.stringify(path);
        const order = [];
        for (const child of node.children || []) {
            if (child.type === 'bookmark' && child.url) {
                order.push('d:' + child.url);
            } else if (child.type === 'folder') {
                const p = [...path, child.title || ''];
                order.push('f:' + JSON.stringify(p));
                walk(child, p);
            }
        }
        map.set(parentKey, order);
    }
    walk(tree, []);
    return map;
}

function pushMapArray(map, key, val) {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(val);
}

function buildMergedTree(bookmarks, folders, orderMaps) {
    const folderByParent = new Map();
    const bookmarksByParent = new Map();
    for (const [k, f] of folders) {
        const parentKey = JSON.stringify(f.path.slice(0, -1));
        pushMapArray(folderByParent, parentKey, k);
    }
    for (const [url, bm] of bookmarks) {
        const parentKey = JSON.stringify(bm.path || []);
        pushMapArray(bookmarksByParent, parentKey, url);
    }
    function orderedChildren(path) {
        const pk = JSON.stringify(path);
        const fKeys = folderByParent.get(pk) || [];
        const uKeys = bookmarksByParent.get(pk) || [];
        const desired = new Set([...fKeys.map(k => 'f:' + k), ...uKeys.map(u => 'd:' + u)]);
        const order = [];
        const seen = new Set();
        for (const map of orderMaps) {
            for (const key of (map.get(pk) || [])) {
                if (desired.has(key) && !seen.has(key)) {
                    order.push(key);
                    seen.add(key);
                }
            }
        }
        for (const key of desired) {
            if (!seen.has(key)) order.push(key);
        }
        return order;
    }
    function nodeFor(key) {
        if (key.startsWith('d:')) {
            const url = key.slice(2);
            const bm = bookmarks.get(url);
            return { type: 'bookmark', title: bm?.title || url, url };
        }
        const fk = key.slice(2);
        const f = folders.get(fk);
        const path = f ? f.path : [];
        return { type: 'folder', title: path[path.length - 1] || '', children: orderedChildren(path).map(nodeFor) };
    }
    return { type: 'folder', title: SPEED_DIAL_FOLDER_TITLE, children: orderedChildren([]).map(nodeFor) };
}

function merge3Value(baseVal, localVal, remoteVal, stats, countConflicts = true) {
    if (valuesEqual(localVal, remoteVal)) return localVal;
    if (valuesEqual(localVal, baseVal)) return remoteVal;
    if (valuesEqual(remoteVal, baseVal)) return localVal;
    if (countConflicts && stats) stats.conflicts++;
    return localVal; // 冲突：保留本地
}

function mergeSnapshots(local, remote, base) {
    const stats = { conflicts: 0 };
    const L = treeToModel(local.tree);
    const R = treeToModel(remote.tree);
    const B = base ? treeToModel(base.tree) : { bookmarks: new Map(), folders: new Map() };

    const mergedBookmarks = new Map();
    const allUrls = new Set([...L.bookmarks.keys(), ...R.bookmarks.keys(), ...B.bookmarks.keys()]);
    for (const url of allUrls) {
        const b = B.bookmarks.get(url);
        const l = L.bookmarks.get(url);
        const r = R.bookmarks.get(url);
        const bv = b ? { title: b.title, path: b.path } : undefined;
        const lv = l ? { title: l.title, path: l.path } : undefined;
        const rv = r ? { title: r.title, path: r.path } : undefined;
        const merged = merge3Value(bv, lv, rv, stats);
        if (merged) mergedBookmarks.set(url, merged);
    }

    const mergedFolders = new Map();
    const allFolderKeys = new Set([...L.folders.keys(), ...R.folders.keys(), ...B.folders.keys()]);
    for (const k of allFolderKeys) {
        const present = merge3Value(
            B.folders.has(k) ? true : undefined,
            L.folders.has(k) ? true : undefined,
            R.folders.has(k) ? true : undefined,
            stats,
            false
        );
        if (present) mergedFolders.set(k, { path: JSON.parse(k) });
    }
    function ensurePath(path) {
        for (let i = 1; i <= (path || []).length; i++) {
            const p = path.slice(0, i);
            mergedFolders.set(JSON.stringify(p), { path: p });
        }
    }
    for (const bm of mergedBookmarks.values()) ensurePath(bm.path || []);
    for (const f of [...mergedFolders.values()]) ensurePath(f.path);

    const orderMaps = [getChildOrder(local.tree), getChildOrder(remote.tree)];
    if (base && base.tree) orderMaps.push(getChildOrder(base.tree));
    const tree = buildMergedTree(mergedBookmarks, mergedFolders, orderMaps);

    let settings;
    if (!base) {
        settings = { ...(local.settings || {}), ...(remote.settings || {}) };
    } else {
        settings = merge3Value(base.settings || {}, local.settings || {}, remote.settings || {}, stats);
    }

    const thumbnails = {};
    for (const url of mergedBookmarks.keys()) {
        const bT = base?.thumbnails?.[url];
        const lT = local.thumbnails?.[url];
        const rT = remote.thumbnails?.[url];
        let t;
        if (!base) t = lT !== undefined ? lT : rT;
        else t = merge3Value(bT, lT, rT, stats, false);
        if (t) thumbnails[url] = t;
    }

    let prefs;
    if (!base) {
        prefs = { ...(local.prefs || {}), ...(remote.prefs || {}) };
    } else {
        prefs = merge3Value(base.prefs || {}, local.prefs || {}, remote.prefs || {}, stats);
    }

    const snapshot = normalizeSnapshotObject({
        app: 'up-speed-dial',
        formatVersion: SNAPSHOT_FORMAT_VERSION,
        createdAt: getNowIso(),
        deviceId: local.deviceId || remote.deviceId || '',
        deviceName: local.deviceName || remote.deviceName || '',
        settings,
        tree,
        thumbnails,
        prefs: prefs || {},
    });
    return { snapshot, stats };
}

// ---------------------------------------------------------------------------
// apply merged snapshot to local bookmarks (reconcile in place)
// ---------------------------------------------------------------------------
function collectFolderPaths(tree) {
    const map = new Map();
    function walk(node, path) {
        for (const child of node.children || []) {
            if (child.type === 'folder') {
                const p = [...path, child.title || ''];
                const k = JSON.stringify(p);
                if (!map.has(k)) map.set(k, p);
                walk(child, p);
            }
        }
    }
    walk(tree, []);
    return map;
}

async function reconcileTree(rootId, desiredTree) {
    const [root] = await chrome.bookmarks.getSubTree(rootId);
    if (!root) throw new Error('speed dial folder missing');

    const existingFolders = new Map();
    const existingBookmarks = new Map();
    function walk(node, path) {
        for (const kid of (node.children || [])) {
            if (kid.url) {
                if (!existingBookmarks.has(kid.url)) existingBookmarks.set(kid.url, []);
                existingBookmarks.get(kid.url).push(kid);
            } else if (kid.type !== 'separator') {
                const p = [...path, kid.title || ''];
                const k = JSON.stringify(p);
                if (!existingFolders.has(k)) existingFolders.set(k, kid);
                walk(kid, p);
            }
        }
    }
    walk(root, []);

    const desiredFolderPaths = collectFolderPaths(desiredTree);
    const folderIdByPath = new Map();
    const desiredFolderIds = new Set();
    const desiredBookmarkIds = new Set();

    const sortedPaths = [...desiredFolderPaths.entries()].sort((a, b) => a[1].length - b[1].length);
    for (const [pathKey, path] of sortedPaths) {
        let id;
        const existing = existingFolders.get(pathKey);
        if (existing) {
            id = existing.id;
        } else {
            const parentPath = path.slice(0, -1);
            const parentKey = JSON.stringify(parentPath);
            const parentId = parentPath.length === 0 ? rootId : folderIdByPath.get(parentKey);
            const created = await chrome.bookmarks.create({
                parentId: parentId || rootId,
                title: path[path.length - 1] || '',
            });
            id = created.id;
        }
        folderIdByPath.set(pathKey, id);
        desiredFolderIds.add(id);
    }

    async function place(parentId, path, children) {
        let index = 0;
        for (const child of children || []) {
            if (child.type === 'folder') {
                const p = [...path, child.title || ''];
                const k = JSON.stringify(p);
                const id = folderIdByPath.get(k);
                if (!id) continue;
                const current = await chrome.bookmarks.get(id).catch(() => []);
                if (current[0] && current[0].parentId !== parentId) {
                    await chrome.bookmarks.move(id, { parentId });
                }
                const desiredTitle = child.title || '';
                const curTitle = current[0]?.title;
                if (curTitle !== desiredTitle) await chrome.bookmarks.update(id, { title: desiredTitle });
                await place(id, p, child.children);
                await chrome.bookmarks.move(id, { parentId, index });
                index++;
            } else if (child.type === 'bookmark' && child.url) {
                const candidates = existingBookmarks.get(child.url) || [];
                let node = candidates.find(n => !desiredBookmarkIds.has(n.id) && n.parentId === parentId)
                    || candidates.find(n => !desiredBookmarkIds.has(n.id));
                if (!node) {
                    node = await chrome.bookmarks.create({ parentId, title: child.title || child.url, url: child.url });
                    if (!existingBookmarks.has(child.url)) existingBookmarks.set(child.url, []);
                    existingBookmarks.get(child.url).push(node);
                } else {
                    if (node.parentId !== parentId) {
                        const moved = await chrome.bookmarks.move(node.id, { parentId });
                        node = { ...node, ...moved };
                    }
                    const desiredTitle = child.title || '';
                    if (desiredTitle && node.title !== desiredTitle) {
                        await chrome.bookmarks.update(node.id, { title: desiredTitle });
                    }
                }
                desiredBookmarkIds.add(node.id);
                await chrome.bookmarks.move(node.id, { parentId, index });
                index++;
            }
        }
    }
    await place(rootId, [], desiredTree.children || []);

    function containsDesired(node) {
        if (desiredFolderIds.has(node.id) || desiredBookmarkIds.has(node.id)) return true;
        return (node.children || []).some(containsDesired);
    }
    async function cleanup(node) {
        for (const kid of (node.children || []).slice()) {
            if (kid.url) {
                if (!desiredBookmarkIds.has(kid.id)) await chrome.bookmarks.remove(kid.id).catch(() => {});
            } else if (kid.type !== 'separator') {
                if (desiredFolderIds.has(kid.id)) {
                    await cleanup(kid);
                } else {
                    const [sub] = await chrome.bookmarks.getSubTree(kid.id).catch(() => []);
                    if (!sub) continue;
                    if (containsDesired(sub)) await cleanup(sub);
                    else await chrome.bookmarks.removeTree(kid.id).catch(() => {});
                }
            }
        }
    }
    const [fresh] = await chrome.bookmarks.getSubTree(rootId);
    await cleanup(fresh);
}

async function applyThumbnailsToStorage(thumbnails) {
    const updates = {};
    for (const [url, t] of Object.entries(thumbnails || {})) {
        if (!url || !t) continue;
        updates[url] = { thumbnail: t.thumbnail || null, bgColor: t.bgColor || null };
        updates[getThumbnailCandidatesKey(url)] = { thumbnails: t.candidates || [] };
    }
    if (Object.keys(updates).length) await chrome.storage.local.set(updates);
}

async function applyMergedSnapshotToLocal(snapshot) {
    const folderId = await getSpeedDialFolderId();
    isApplyingSync = true;
    try {
        await reconcileTree(folderId, snapshot.tree);
        const stored = await chrome.storage.local.get('settings');
        const localSettings = stored.settings || {};
        const nextSettings = { ...(snapshot.settings || {}) };
        if (localSettings.currentFolder) nextSettings.currentFolder = localSettings.currentFolder;
        await chrome.storage.local.set({ settings: nextSettings });
        if (snapshot.prefs && snapshot.prefs.wallpaperRotate) {
            await chrome.storage.local.set({ wallpaperRotate: snapshot.prefs.wallpaperRotate });
        }
        await applyThumbnailsToStorage(snapshot.thumbnails);
    } finally {
        isApplyingSync = false;
    }
}

// ---------------------------------------------------------------------------
// Google Drive helpers (Google-only)
// ---------------------------------------------------------------------------
async function getDriveAccessToken(interactive) {
    return new Promise((resolve, reject) => {
        chrome.identity.getAuthToken({ interactive: !!interactive }, token => {
            const err = chrome.runtime.lastError;
            if (err || !token) {
                reject(err ? new Error(err.message) : new Error('no-token'));
                return;
            }
            resolve(token);
        });
    });
}

async function removeCachedToken(token) {
    return new Promise(resolve => {
        chrome.identity.removeCachedAuthToken({ token }, () => resolve());
    });
}

async function revokeDriveAccessToken() {
    let token = null;
    try {
        token = await getDriveAccessToken(false);
    } catch (err) {
        token = null;
    }
    if (token) {
        // Revoke the OAuth grant at Google; removing only the cached token lets
        // chrome.identity silently mint a new one and the UI looks still connected.
        try {
            await fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(token), {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
            });
        } catch (err) { /* best effort */ }
        await removeCachedToken(token);
    }
    // Also clear any cached tokens Chrome keeps for this extension.
    if (typeof chrome.identity.clearAllCachedAuthTokens === 'function') {
        await new Promise(resolve => chrome.identity.clearAllCachedAuthTokens(() => resolve()));
    }
}

async function driveApiFetch(path, token, options = {}) {
    return fetch(`https://www.googleapis.com/drive/v3/${path}`, {
        ...options,
        headers: {
            'Authorization': `Bearer ${token}`,
            ...(options.headers || {}),
        },
    });
}

async function driveRequest(path, options = {}, opts = {}) {
    const interactive = !!opts.interactive;
    let token = await getDriveAccessToken(interactive);
    let res = await driveApiFetch(path, token, options);
    if (res.status === 401) {
        await removeCachedToken(token);
        token = await getDriveAccessToken(interactive);
        res = await driveApiFetch(path, token, options);
    }
    return res;
}

async function driveUpload(path, makeBody, interactive = false) {
    // Drive media uploads must use the /upload endpoint, not /drive/v3
    // (posting multipart to /drive/v3/files returns HTTP 400).
    const uploadUrl = `https://www.googleapis.com/upload/drive/v3/${path}`;
    let token = await getDriveAccessToken(interactive);
    let res = await fetch(uploadUrl, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` },
        body: makeBody(),
    });
    if (res.status === 401) {
        await removeCachedToken(token);
        token = await getDriveAccessToken(interactive);
        res = await fetch(uploadUrl, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}` },
            body: makeBody(),
        });
    }
    return res;
}

async function ensureDriveBackupFolder() {
    const q = encodeURIComponent(`name = '${DRIVE_BACKUP_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
    const list = await driveRequest(`files?q=${q}&pageSize=1&fields=files(id,name)`);
    if (!list.ok) throw new Error(`drive list failed: ${list.status}`);
    const data = await list.json();
    if (data.files && data.files.length) return data.files[0].id;

    const create = await driveRequest('files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: DRIVE_BACKUP_FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
    });
    if (!create.ok) throw new Error(`drive folder create failed: ${create.status}`);
    const folder = await create.json();
    return folder.id;
}

async function listDriveBackupFiles() {
    const q = encodeURIComponent(`(name contains '${DRIVE_BACKUP_FILE_PREFIX}' or name contains '${LEGACY_DRIVE_BACKUP_FILE_PREFIX}') and trashed = false`);
    const res = await driveRequest(`files?q=${q}&orderBy=createdTime desc&pageSize=100&fields=files(id,name,createdTime,size,appProperties)`);
    if (!res.ok) throw new Error(`drive list failed: ${res.status}`);
    const data = await res.json();
    return data.files || [];
}

function mapDriveFile(file) {
    const props = file.appProperties || {};
    return {
        id: file.id,
        name: file.name,
        createdTime: file.createdTime,
        size: Number(file.size || 0),
        deviceName: props.deviceName || '',
        deviceId: props.deviceId || '',
        dials: Number(props.dials || 0),
        folders: Number(props.folders || 0),
        legacy: !file.appProperties,
        encrypted: props.encrypted === 'true',
        payloadHash: props.payloadHash || '',
        formatVersion: props.formatVersion ? Number(props.formatVersion) : 0,
    };
}

async function getDriveFileText(fileId) {
    const res = await driveRequest(`files/${fileId}?alt=media`);
    if (!res.ok) throw new Error(`drive download failed: ${res.status}`);
    return res.text();
}

async function uploadPayloadToDrive(payload, exportedAt, props = {}) {
    const folderId = await ensureDriveBackupFolder();
    const deviceSlug = sanitizeBackupDeviceName(props.deviceName);
    const filename = `${DRIVE_BACKUP_FILE_PREFIX}${deviceSlug}-${String(exportedAt).replace(/[:.]/g, '-')}.json`;
    const appProperties = {};
    for (const [k, v] of Object.entries(props)) {
        if (v !== undefined && v !== null) appProperties[k] = String(v).slice(0, 120);
    }
    const metadata = { name: filename, mimeType: 'application/json', parents: [folderId], appProperties };
    const makeBody = () => {
        const form = new FormData();
        form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
        form.append('file', new Blob([JSON.stringify(payload)], { type: 'application/json' }));
        return form;
    };
    const res = await driveUpload('files?uploadType=multipart', makeBody, true);
    if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new Error(`drive upload failed: ${res.status}${detail ? ' ' + detail.slice(0, 300) : ''}`);
    }
    return res.json();
}

async function pruneDriveBackups(keep) {
    try {
        const files = await listDriveBackupFiles();
        const keepIds = new Set(files.slice(0, Math.max(1, Number(keep) || 30)).map(f => f.id));
        const days = new Set();
        const cutoff = Date.now() - KEEP_DAILY_DAYS * 24 * 3600 * 1000;
        for (const f of files) {
            const t = Date.parse(f.createdTime || '');
            if (!isNaN(t) && t >= cutoff) {
                const day = new Date(t).toISOString().slice(0, 10);
                if (!days.has(day)) {
                    days.add(day);
                    keepIds.add(f.id);
                }
            }
        }
        for (const f of files) {
            if (keepIds.has(f.id)) continue;
            const res = await driveRequest(`files/${f.id}`, { method: 'DELETE' });
            if (!res.ok && res.status !== 404) console.warn('prune failed', f.id, res.status);
        }
    } catch (err) {
        console.warn('pruneDriveBackups:', err);
    }
}

// payload encryption wrapper
async function prepareBackupPayload(snapshot) {
    const cfg = await getSyncConfig();
    const exportedAt = snapshot.createdAt || getNowIso();
    if (cfg.encryptBackups && cfg.backupPassword) {
        return { payload: await encryptJson(snapshot, cfg.backupPassword), encrypted: true, exportedAt };
    }
    return { payload: snapshot, encrypted: false, exportedAt };
}

async function parseBackupPayload(payload, passwordOverride) {
    if (isEncryptedEnvelope(payload)) {
        const cfg = await getSyncConfig();
        const passphrase = passwordOverride || cfg.backupPassword;
        if (!passphrase) throw new Error('encrypted backup requires a passphrase');
        return decryptJson(payload, passphrase);
    }
    return payload;
}

async function uploadSnapshotToCloud(snapshot, hash, cfg) {
    const { payload, encrypted, exportedAt } = await prepareBackupPayload(snapshot);
    const counts = countSnapshot(snapshot);
    return uploadPayloadToDrive(payload, exportedAt, {
        deviceId: await getDeviceId(),
        deviceName: await getDeviceName(),
        dials: counts.dials,
        folders: counts.folders,
        formatVersion: SNAPSHOT_FORMAT_VERSION,
        payloadHash: hash,
        encrypted: encrypted ? 'true' : 'false',
    });
}

async function saveLocalSnapshot(snapshot) {
    const stored = await chrome.storage.local.get(LOCAL_BACKUP_HISTORY_KEY);
    const history = Array.isArray(stored[LOCAL_BACKUP_HISTORY_KEY]) ? stored[LOCAL_BACKUP_HISTORY_KEY] : [];
    history.unshift({ at: getNowIso(), snapshot });
    await chrome.storage.local.set({ [LOCAL_BACKUP_HISTORY_KEY]: history.slice(0, MAX_LOCAL_BACKUPS) });
}

// ---------------------------------------------------------------------------
// sync orchestrators
// ---------------------------------------------------------------------------
function syncNow() {
    if (syncInFlight) return syncInFlight;
    syncInFlight = doSyncNow().finally(() => { syncInFlight = null; });
    return syncInFlight;
}

async function doSyncNow() {
    try {
        const cfg = await getSyncConfig();
        try {
            await getDriveAccessToken(false);
        } catch (err) {
            return { ok: false, needsAuth: true, error: 'google-not-connected' };
        }

        const state = await getSyncState();
        const local = await buildLocalSnapshot();
        const localHash = await computeSnapshotHash(local);
        const localCounts = countSnapshot(local);
        const localIsEmpty = localCounts.dials === 0 && localCounts.folders === 0;

        // after a restore: push local as canonical without merging old remote back.
        // Never let an empty local snapshot replace a readable remote backup.
        if (state.forceUpload && !localIsEmpty) {
            const result = await uploadSnapshotToCloud(local, localHash, cfg);
            if (state.hash !== localHash) await saveLocalSnapshot(local);
            await chrome.storage.local.set({
                [SYNC_BASE_KEY]: snapshotContent(local),
                [SYNC_STATE_KEY]: { lastSyncedAt: getNowIso(), fileId: result.id, hash: localHash, forceUpload: false },
                [LAST_BACKUP_KEY]: { at: getNowIso(), uploaded: true },
            });
            await pruneDriveBackups(cfg.keepBackups);
            broadcastToNewtab({ type: 'syncStatus' });
            return { ok: true, uploaded: true, applied: false, conflicts: 0 };
        }

        const files = await listDriveBackupFiles();
        let latest = files[0] || null;
        let remote = null;
        let remoteHash = null;
        let remoteNeedUpload = false;

        async function readRemoteFile(file) {
            const text = await getDriveFileText(file.id);
            const payload = JSON.parse(text);
            const snapshotRaw = await parseBackupPayload(payload, cfg.backupPassword);
            const snapshot = await parseSnapshot(snapshotRaw);
            const hash = file.appProperties?.payloadHash || await computeSnapshotHash(snapshot);
            const encrypted = file.appProperties?.encrypted === 'true';
            const wantEncrypted = !!(cfg.encryptBackups && cfg.backupPassword);
            return {
                snapshot,
                hash,
                needUpload: encrypted !== wantEncrypted,
            };
        }

        if (latest) {
            let read;
            try {
                read = await readRemoteFile(latest);
            } catch (err) {
                return { ok: false, error: '无法读取云端最新备份：' + (err.message || err) + '（请检查备份密码）' };
            }

            remote = read.snapshot;
            remoteHash = read.hash;
            remoteNeedUpload = read.needUpload;
        }

        const storedBase = await chrome.storage.local.get(SYNC_BASE_KEY);
        const base = storedBase[SYNC_BASE_KEY] || null;
        const baseSnapshot = base ? { tree: base.tree, settings: base.settings || {}, thumbnails: base.thumbnails || {}, prefs: base.prefs || {} } : null;

        let merged;
        let stats = { conflicts: 0 };
        if (!remote) {
            merged = local;
        } else if (localIsEmpty) {
            // Rule: a blank device downloads the latest cloud backup as-is.
            // Older backups can be chosen manually from History.
            merged = remote;
        } else {
            const res = mergeSnapshots(local, remote, baseSnapshot);
            merged = res.snapshot;
            stats = res.stats;
        }
        const mergedHash = await computeSnapshotHash(merged);
        let applied = false;
        let uploaded = false;
        let uploadedFile = null;

        if (mergedHash !== localHash) {
            await applyMergedSnapshotToLocal(merged);
            applied = true;
        }

        const latestIsLegacy = latest && !latest.appProperties;
        const remoteIsEmpty = remote && (() => {
            const c = countSnapshot(remote);
            return c.dials === 0 && c.folders === 0;
        })();
        if (!(localIsEmpty && (!remote || remoteIsEmpty)) &&
            (!remote || mergedHash !== remoteHash || latestIsLegacy || remoteNeedUpload)) {
            uploadedFile = await uploadSnapshotToCloud(merged, mergedHash, cfg);
            uploaded = true;
        }

        if (state.hash !== mergedHash) await saveLocalSnapshot(merged);
        await chrome.storage.local.set({
            [SYNC_BASE_KEY]: snapshotContent(merged),
            [SYNC_STATE_KEY]: { lastSyncedAt: getNowIso(), fileId: uploaded ? uploadedFile.id : (latest ? latest.id : null), hash: mergedHash, forceUpload: false },
            [LAST_BACKUP_KEY]: { at: getNowIso(), uploaded },
        });
        if (uploaded) await pruneDriveBackups(cfg.keepBackups);

        broadcastToNewtab({ type: 'syncStatus' });
        if (applied) broadcastToNewtab({ type: 'syncApplied', data: { applied: true, reload: true } });
        return { ok: true, uploaded, applied, conflicts: stats.conflicts || 0 };
    } catch (err) {
        return { ok: false, error: String(err.message || err) };
    }
}

async function maybeRunAutoSync() {
    try {
        const cfg = await getSyncConfig();
        if (!cfg.autoSync) return;
        await syncNow();
    } catch (err) {
        console.warn('maybeRunAutoSync:', err);
    }
}

// ---------------------------------------------------------------------------
// settings / status / connections
// ---------------------------------------------------------------------------
async function setAutoBackup(data = {}) {
    const stored = await chrome.storage.local.get(SYNC_SETTINGS_KEY);
    const cfg = { ...SYNC_DEFAULTS, ...(stored[SYNC_SETTINGS_KEY] || {}), ...data };
    await chrome.storage.local.set({ [SYNC_SETTINGS_KEY]: cfg });
    await setupBackgroundSchedules();
    return { ok: true, cfg };
}

async function connectDrive() {
    try {
        await getDriveAccessToken(true);
        const stored = await chrome.storage.local.get(SYNC_SETTINGS_KEY);
        const cfg = { ...SYNC_DEFAULTS, ...(stored[SYNC_SETTINGS_KEY] || {}), driveAuthorized: true };
        await chrome.storage.local.set({ [SYNC_SETTINGS_KEY]: cfg });
        return { ok: true, authorized: true };
    } catch (err) {
        return { ok: false, authorized: false, error: String(err.message || err) };
    }
}

async function disconnectDrive() {
    await revokeDriveAccessToken();
    const stored = await chrome.storage.local.get(SYNC_SETTINGS_KEY);
    const cfg = { ...SYNC_DEFAULTS, ...(stored[SYNC_SETTINGS_KEY] || {}), driveAuthorized: false };
    await chrome.storage.local.set({ [SYNC_SETTINGS_KEY]: cfg });
    return { ok: true, authorized: false };
}

async function getSyncStatus() {
    const stored = await chrome.storage.local.get([SYNC_SETTINGS_KEY, LAST_BACKUP_KEY, SYNC_STATE_KEY]);
    const cfg = { ...SYNC_DEFAULTS, ...(stored[SYNC_SETTINGS_KEY] || {}) };
    const state = stored[SYNC_STATE_KEY] || {};
    let authorized = false;
    try {
        await getDriveAccessToken(false);
        authorized = true;
    } catch (err) { /* not connected */ }
    return {
        ok: true,
        authorized,
        cfg,
        lastBackup: stored[LAST_BACKUP_KEY] || null,
        lastSyncedAt: state.lastSyncedAt || null,
        deviceName: await getDeviceName(),
    };
}

// ---------------------------------------------------------------------------
// version list / restore / download / delete
// ---------------------------------------------------------------------------
async function listBackupVersions() {
    try {
        const files = await listDriveBackupFiles();
        const versions = files.map(mapDriveFile);
        const stored = await chrome.storage.local.get(PRE_RESTORE_KEY);
        return { ok: true, versions, canUndo: !!stored[PRE_RESTORE_KEY] };
    } catch (err) {
        return { ok: false, error: String(err.message || err) };
    }
}

function makeRestoreFolderTitle() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `Up Speed Dial (restored ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())})`;
}

async function writeTreeToFolder(folderId, tree) {
    for (const child of tree.children || []) {
        if (child.type === 'folder') {
            const created = await chrome.bookmarks.create({ parentId: folderId, title: child.title || '' });
            await writeTreeToFolder(created.id, child);
        } else if (child.type === 'bookmark' && child.url) {
            await chrome.bookmarks.create({ parentId: folderId, title: child.title || child.url, url: child.url });
        }
    }
}

async function applyRestoreSnapshot(snapshot) {
    const prev = await buildLocalSnapshot();
    await chrome.storage.local.set({ [PRE_RESTORE_KEY]: prev });

    let newFolderId;
    isApplyingSync = true;
    try {
        const currentRootId = await getSpeedDialFolderId();
        const [currentRoot] = await chrome.bookmarks.get(currentRootId).catch(() => []);
        const parentArgs = currentRoot && currentRoot.parentId && currentRoot.parentId !== '0'
            ? { parentId: currentRoot.parentId }
            : {};
        const newFolder = await chrome.bookmarks.create({ ...parentArgs, title: makeRestoreFolderTitle() });
        newFolderId = newFolder.id;
        await writeTreeToFolder(newFolder.id, snapshot.tree);

        const nextSettings = { ...(snapshot.settings || {}), currentFolder: newFolder.id };
        delete nextSettings.wallpaperSrc;
        await chrome.storage.local.set({
            settings: nextSettings,
            [SPEED_DIAL_FOLDER_KEY]: newFolder.id,
        });
        if (snapshot.prefs && snapshot.prefs.wallpaperRotate) {
            await chrome.storage.local.set({ wallpaperRotate: snapshot.prefs.wallpaperRotate });
        }
        await applyThumbnailsToStorage(snapshot.thumbnails);

        const hash = await computeSnapshotHash(snapshot);
        await chrome.storage.local.set({
            [SYNC_STATE_KEY]: { ...(await getSyncState()), forceUpload: true, hash },
        });
    } finally {
        isApplyingSync = false;
    }

    await refreshOpen();
    await broadcastToNewtab({ type: 'syncApplied', data: { reload: true } });
    return { ok: true, folderId: newFolderId };
}

async function restoreVersion(data = {}) {
    try {
        let snapshotRaw;
        if (data.snapshot) {
            // Migration path: a JSON backup downloaded from Google Drive (created
            // by an older OAuth client) is posted here as a raw payload.
            snapshotRaw = await parseBackupPayload(data.snapshot, data.password);
        } else if (data.fileId) {
            const text = await getDriveFileText(data.fileId);
            const payload = JSON.parse(text);
            snapshotRaw = await parseBackupPayload(payload, data.password);
        } else if (data.localIndex !== undefined) {
            const stored = await chrome.storage.local.get(LOCAL_BACKUP_HISTORY_KEY);
            const item = (stored[LOCAL_BACKUP_HISTORY_KEY] || [])[Number(data.localIndex)];
            if (!item) throw new Error('backup not found');
            snapshotRaw = item.snapshot;
        } else {
            throw new Error('missing fileId');
        }
        const snapshot = await parseSnapshot(snapshotRaw);
        return await applyRestoreSnapshot(snapshot);
    } catch (err) {
        return { ok: false, error: String(err.message || err) };
    }
}

async function undoLastRestore() {
    try {
        const stored = await chrome.storage.local.get(PRE_RESTORE_KEY);
        if (!stored[PRE_RESTORE_KEY]) return { ok: false, error: 'nothing to undo' };
        const snapshot = await parseSnapshot(stored[PRE_RESTORE_KEY]);
        return await applyRestoreSnapshot(snapshot);
    } catch (err) {
        return { ok: false, error: String(err.message || err) };
    }
}

async function downloadBackupVersion(data = {}) {
    try {
        if (!data.fileId) throw new Error('missing fileId');
        const text = await getDriveFileText(data.fileId);
        const deviceSlug = sanitizeBackupDeviceName(data.deviceName);
        const filename = `${DRIVE_BACKUP_FILE_PREFIX}${deviceSlug}-${new Date().toISOString().slice(0, 10)}.json`;
        const url = 'data:application/json;charset=utf-8,' + encodeURIComponent(text);
        await chrome.downloads.download({ url, filename, saveAs: true });
        return { ok: true };
    } catch (err) {
        return { ok: false, error: String(err.message || err) };
    }
}

async function deleteBackupVersion(data = {}) {
    try {
        if (!data.fileId) throw new Error('missing fileId');
        const res = await driveRequest(`files/${data.fileId}`, { method: 'DELETE' });
        if (!res.ok && res.status !== 404) throw new Error(`drive delete failed: ${res.status}`);
        return { ok: true };
    } catch (err) {
        return { ok: false, error: String(err.message || err) };
    }
}

// ---------------------------------------------------------------------------
// alarms
// ---------------------------------------------------------------------------
async function handleAlarm(alarm) {
    switch (alarm.name) {
        case 'yasd-auto-sync':
        case 'yasd-auto-backup':
        case 'yasd-startup-sync':
            await maybeRunAutoSync();
            break;
        case 'yasd-wallpaper-rotate':
            await rotateWallpaperNow({ silent: true });
            break;
    }
}

async function setupBackgroundSchedules() {
    const stored = await chrome.storage.local.get([SYNC_SETTINGS_KEY, WALLPAPER_ROTATE_KEY]);
    const cfg = { ...SYNC_DEFAULTS, ...(stored[SYNC_SETTINGS_KEY] || {}) };

    // auto sync (smart merge) + legacy auto-backup alarm removal
    await chrome.alarms.clear('yasd-auto-sync');
    await chrome.alarms.clear('yasd-auto-backup');
    if (cfg.autoSync) {
        chrome.alarms.create('yasd-auto-sync', { periodInMinutes: AUTO_SYNC_PERIOD_MINUTES });
    }

    // wallpaper rotation alarm
    const rotate = stored[WALLPAPER_ROTATE_KEY] || {};
    await chrome.alarms.clear('yasd-wallpaper-rotate');
    if (rotate.enabled) {
        const minutes = ({ hourly: 60, daily: 60 * 24, newtab: 0 })[rotate.interval] || 60 * 24;
        if (minutes > 0) chrome.alarms.create('yasd-wallpaper-rotate', { periodInMinutes: minutes });
    }

    // one-shot startup sync (maybeRunAutoSync no-ops unless autoSync is on)
    chrome.alarms.create('yasd-startup-sync', { delayInMinutes: 1 });
}

function broadcastToNewtab(message) {
    try {
        const p = chrome.runtime.sendMessage({ target: 'newtab', ...message });
        if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (err) { /* no listener */ }
}


// ============================================================================
// WALLPAPER MODULE — open-source wallpaper + auto rotation
// ----------------------------------------------------------------------------
// Providers: Picsum (no key), Unsplash (API key), Pexels (API key). A keyed
// provider without a key (or any fetch failure) transparently falls back to
// Picsum. We keep a short history and a favorites list, both as data URIs.
// ============================================================================

const WALLPAPER_SOURCE_KEY = 'wallpaperSource'; // 'default' | 'custom' | 'picsum' | 'unsplash' | 'pexels'
const WALLPAPER_KEYS_KEY = 'wallpaperKeys';      // { unsplash: '', pexels: '' }
const WALLPAPER_HISTORY_KEY = 'wallpaperHistory';
const WALLPAPER_FAVORITES_KEY = 'wallpaperFavorites';
const PICSUM_WIDTH = 1920;
const PICSUM_HEIGHT = 1080;
const MAX_WALLPAPER_HISTORY = 10;

function blobToDataUri(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

async function fetchPicsumWallpaper() {
    // random seed forces a fresh image each call; 'jpg' + fixed size keeps it light
    const seed = Math.floor(Math.random() * 1e6);
    const url = `https://picsum.photos/seed/${seed}/${PICSUM_WIDTH}/${PICSUM_HEIGHT}.jpg`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`picsum fetch failed: ${res.status}`);
    return blobToDataUri(await res.blob());
}

async function fetchUnsplashWallpaper(key) {
    if (!key) throw new Error('unsplash: missing API key');
    const res = await fetch(`https://api.unsplash.com/photos/random?client_id=${encodeURIComponent(key)}&orientation=landscape&count=1`);
    if (!res.ok) throw new Error(`unsplash fetch failed: ${res.status}`);
    const [photo] = await res.json();
    const raw = photo?.urls?.raw || photo?.urls?.full;
    if (!raw) throw new Error('unsplash: no image url');
    const img = await fetch(`${raw}&w=1920&h=1080&fit=crop`);
    if (!img.ok) throw new Error(`unsplash image fetch failed: ${img.status}`);
    return blobToDataUri(await img.blob());
}

async function fetchPexelsWallpaper(key) {
    if (!key) throw new Error('pexels: missing API key');
    const page = Math.floor(Math.random() * 20) + 1;
    const res = await fetch(`https://api.pexels.com/v1/search?query=nature&orientation=landscape&per_page=1&page=${page}`, {
        headers: { Authorization: key }
    });
    if (!res.ok) throw new Error(`pexels fetch failed: ${res.status}`);
    const data = await res.json();
    const src = data?.photos?.[0]?.src?.large2x || data?.photos?.[0]?.src?.large;
    if (!src) throw new Error('pexels: no image url');
    const img = await fetch(src);
    if (!img.ok) throw new Error(`pexels image fetch failed: ${img.status}`);
    return blobToDataUri(await img.blob());
}

async function getWallpaperKeys() {
    const stored = await chrome.storage.local.get(WALLPAPER_KEYS_KEY);
    return stored[WALLPAPER_KEYS_KEY] || {};
}

async function getActiveWallpaperSource() {
    const stored = await chrome.storage.local.get(WALLPAPER_SOURCE_KEY);
    return stored[WALLPAPER_SOURCE_KEY] || 'default';
}

async function fetchWallpaperForSource(source, keys) {
    switch (source) {
        case 'unsplash': return fetchUnsplashWallpaper(keys.unsplash);
        case 'pexels': return fetchPexelsWallpaper(keys.pexels);
        case 'picsum':
        default: return fetchPicsumWallpaper();
    }
}

async function recordWallpaperHistory(dataUri) {
    const stored = await chrome.storage.local.get(WALLPAPER_HISTORY_KEY);
    const history = Array.isArray(stored[WALLPAPER_HISTORY_KEY]) ? stored[WALLPAPER_HISTORY_KEY] : [];
    const next = [dataUri, ...history.filter(u => u !== dataUri)].slice(0, MAX_WALLPAPER_HISTORY);
    await chrome.storage.local.set({ [WALLPAPER_HISTORY_KEY]: next });
}

async function setWallpaperSource(data = {}) {
    const source = data.source || 'default';
    await chrome.storage.local.set({ [WALLPAPER_SOURCE_KEY]: source });
    if (data.keys) {
        await chrome.storage.local.set({ [WALLPAPER_KEYS_KEY]: { ...(await getWallpaperKeys()), ...data.keys } });
    }

    if (source === 'picsum' || source === 'unsplash' || source === 'pexels') {
        const keys = await getWallpaperKeys();
        let dataUri = await fetchWallpaperForSource(source, keys).catch(() => null);
        if (!dataUri) dataUri = await fetchPicsumWallpaper().catch(() => null);
        if (dataUri) {
            await chrome.storage.local.set({ wallpaperSrc: dataUri });
            await recordWallpaperHistory(dataUri);
        }
    }
    await setupBackgroundSchedules();
    await broadcastToNewtab({ type: 'wallpaperChanged' });
    return { ok: true, source };
}

async function setWallpaperRotate(data = {}) {
    const rotate = { enabled: !!data.enabled, interval: data.interval || 'daily' };
    await chrome.storage.local.set({ [WALLPAPER_ROTATE_KEY]: rotate });
    await setupBackgroundSchedules();
    return { ok: true, rotate };
}

async function setWallpaperKeys(data = {}) {
    const keys = { ...(await getWallpaperKeys()), ...(data.keys || {}) };
    await chrome.storage.local.set({ [WALLPAPER_KEYS_KEY]: keys });
    return { ok: true, keys };
}

async function rotateWallpaperNow(data = {}) {
    try {
        const source = await getActiveWallpaperSource();
        const keys = await getWallpaperKeys();
        let dataUri = await fetchWallpaperForSource(source, keys).catch(() => null);
        if (!dataUri) dataUri = await fetchPicsumWallpaper().catch(() => null);
        if (!dataUri) throw new Error('wallpaper fetch failed');
        await chrome.storage.local.set({ wallpaperSrc: dataUri });
        await recordWallpaperHistory(dataUri);
        await broadcastToNewtab({ type: 'wallpaperChanged' });
        return { ok: true, silent: !!data.silent };
    } catch (err) {
        return { ok: false, error: String(err.message || err) };
    }
}

async function toggleWallpaperFavorite(data = {}) {
    const stored = await chrome.storage.local.get(WALLPAPER_FAVORITES_KEY);
    const favorites = Array.isArray(stored[WALLPAPER_FAVORITES_KEY]) ? stored[WALLPAPER_FAVORITES_KEY] : [];
    const dataUri = data.dataUri || (await chrome.storage.local.get('wallpaperSrc')).wallpaperSrc;
    if (!dataUri) return { ok: false, error: 'no wallpaper' };
    const exists = favorites.includes(dataUri);
    const next = exists ? favorites.filter(u => u !== dataUri) : [dataUri, ...favorites];
    await chrome.storage.local.set({ [WALLPAPER_FAVORITES_KEY]: next });
    return { ok: true, isFavorite: !exists };
}

async function getWallpaperLibrary() {
    const stored = await chrome.storage.local.get([WALLPAPER_HISTORY_KEY, WALLPAPER_FAVORITES_KEY, 'wallpaperSrc']);
    return {
        ok: true,
        current: stored.wallpaperSrc || null,
        history: stored[WALLPAPER_HISTORY_KEY] || [],
        favorites: stored[WALLPAPER_FAVORITES_KEY] || [],
    };
}

async function setWallpaperFromLibrary(data = {}) {
    if (data.dataUri) {
        await chrome.storage.local.set({ wallpaperSrc: data.dataUri });
        await broadcastToNewtab({ type: 'wallpaperChanged' });
    }
    return { ok: true };
}

// Exported for unit tests only (not used by the extension at runtime).
export const __testHooks = {
    stableStringify,
    computeSnapshotHash,
    convertLegacyYasdToV4,
    parseSnapshot,
    mergeSnapshots,
    buildLocalSnapshot,
    reconcileTree,
};
