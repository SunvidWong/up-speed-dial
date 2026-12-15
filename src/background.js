// Up Speed Dial — a new speed dial / new-tab plugin
// Based on Yet Another Speed Dial, copyright 2019 dev@conceptualspace.net (MIT)
// absolutely no warranty is expressed or implied

import { encryptJson, decryptJson, isEncryptedEnvelope } from './shared/backup-crypto.mjs';

'use strict';

const THUMBNAIL_CANDIDATES_KEY_PREFIX = 'thumbnailCandidates:';
// storage key holding the id of a bookmarks folder adopted as the speed dial root
const SPEED_DIAL_FOLDER_KEY = 'speedDialFolderId';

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
		// --- sync / backup (Google Drive + multi-device) ---
		case 'backupNow':
			runBackupNow(message.data).then(r => respond(sendResponse, r));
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
		case 'listBackups':
			listDriveBackups().then(r => respond(sendResponse, r));
			break;
		case 'listLocalBackups':
			listLocalBackups().then(r => respond(sendResponse, r));
			break;
		case 'restoreBackup':
			restoreBackupFromDrive(message.data).then(r => respond(sendResponse, r));
			break;
		case 'restoreLocalBackup':
			restoreLocalBackup(message.data).then(r => respond(sendResponse, r));
			break;
		case 'getSyncStatus':
			getSyncStatus().then(r => respond(sendResponse, r));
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
  
  return new Promise((resolve, reject) => {
    let finished = false;
    chrome.windows.create({
        url: url,
        focused: false,
        width: 1280,
        height: 720,
        type: 'popup'
    }).then((popup) => {
        if (!popup.tabs || !popup.tabs.length) {
          chrome.windows.remove(popup.id)
          return resolve(null)
        }

        const tabId = popup.tabs[0].id
        let loadingInterval;
        let hasScreenshot = false;

        const cleanup = (result = null) => {
            if (finished) return;
            finished = true;

            clearInterval(loadingInterval);
            clearTimeout(focusTimeout);
            clearTimeout(timeout);

            chrome.windows.remove(popup.id).catch(() => {});
            resolve(result);
        };
        
        chrome.tabs.update(tabId, {
          muted: true,
          active: true
        })

        const timeout = setTimeout(() => {
          cleanup();
        }, 10000)

        // Focus window after 5s if we don't have a screenshot yet
        const focusTimeout = setTimeout(() => {
          if (!hasScreenshot && !finished) {
            chrome.windows.update(popup.id, { focused: true });
          }
        }, 5000);

        loadingInterval = setInterval(() => {
          chrome.tabs.get(tabId).then((tab) => {
            'complete' === tab.status &&
              (clearInterval(loadingInterval),
              setTimeout(() => {
                // delay to let page render
                chrome.tabs
                  .captureVisibleTab(popup.id)
                  .then((screenshot) => {
                    hasScreenshot = true;
                    cleanup(screenshot);
                  })
                  .catch(() => {
                    console.log("Error capturing screenshot");
                    cleanup();
                  })
              }, 2000))
          })
        }, 200)
      })
  })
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
    const bookmarks = await chrome.bookmarks.search({ title: 'Speed Dial' });
    const folder = (bookmarks || []).find(isBookmarkFolder);
    if (!folder) return;

    const [root] = await chrome.bookmarks.getSubTree(folder.id);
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

	const bookmarks = await chrome.bookmarks.search({ title: 'Speed Dial' });
    const match = (bookmarks || []).find(isBookmarkFolder);
	const folderId = match ? match.id : (await chrome.bookmarks.create({ title: 'Speed Dial' })).id;

	// only reached when an adopted folder is gone
	if (adoptedId) {
		await chrome.storage.local.remove(SPEED_DIAL_FOLDER_KEY);
	}

	return folderId;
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
                const result = await chrome.storage.sync.get('showReleaseNotes');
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
    if (!autoBackupDebounceTimer) {
        clearTimeout(autoBackupDebounceTimer);
    }
    autoBackupDebounceTimer = setTimeout(() => {
        autoBackupDebounceTimer = null;
        maybeRunAutoBackup();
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
// SYNC / BACKUP MODULE
// ----------------------------------------------------------------------------
// Provides two independent but related features:
//
// 1. AUTO-BACKUP TO GOOGLE DRIVE — snapshots the speed-dial bookmarks, folders,
//    settings and cached thumbnails into a single JSON document and uploads it
//    to Google Drive (via chrome.identity + Drive REST v3). A debounced backup
//    runs after bookmark edits and a periodic chrome.alarms backup keeps a
//    rolling history even when the new-tab page is closed.
//
// 2. MULTI-DEVICE SYNC — settings are mirrored into chrome.storage.sync so they
//    follow the signed-in browser profile. The newest Drive backup is also used
//    as a cross-device restore point: on startup, if the remote snapshot is
//    newer than the local one, the user can pull it down in one click (or it can
//    be applied automatically when autoSync is enabled).
//
// NOTE: chrome.identity OAuth requires a real Google OAuth client id. Fill
// "oauth2.client_id" in manifest.json (console.cloud.google.com → create an
// OAuth client for a "Chrome App / Extension" and add the extension's ID).
// Until then, backups gracefully fall back to downloading the JSON file.
// ============================================================================

const DRIVE_BACKUP_FOLDER_NAME = 'Speed Dial Backups';
const DRIVE_BACKUP_FILE_PREFIX = 'yasd-backup-';
const SYNC_SETTINGS_KEY = 'syncSettings';          // chrome.storage.local
const LAST_BACKUP_KEY = 'lastBackup';              // chrome.storage.local
const LAST_SYNC_PULL_KEY = 'lastSyncPull';         // chrome.storage.local
const WALLPAPER_ROTATE_KEY = 'wallpaperRotate';    // chrome.storage.local
const LOCAL_BACKUP_HISTORY_KEY = 'localBackupHistory'; // chrome.storage.local

// central constants so the new-tab UI and worker agree on names/limits
const SYNC_DEFAULTS = {
    autoBackup: false,
    autoBackupIntervalMinutes: 60 * 24, // daily
    autoSync: false,
    driveAuthorized: false,
    encryptBackups: false,
    backupPassword: '',
    keepBackups: 5,
};

const MAX_LOCAL_BACKUPS = 5;

function getNowIso() {
    return new Date().toISOString();
}

function getSyncConfig() {
    return chrome.storage.local.get(SYNC_SETTINGS_KEY).then(stored => ({ ...SYNC_DEFAULTS, ...(stored[SYNC_SETTINGS_KEY] || {}) }));
}

// wrap a snapshot for storage/upload, encrypting when the user opted in
async function prepareBackupPayload(snapshot) {
    const cfg = await getSyncConfig();
    const exportedAt = snapshot.yasd?.exportedAt || getNowIso();
    if (cfg.encryptBackups && cfg.backupPassword) {
        return { payload: await encryptJson(snapshot, cfg.backupPassword), encrypted: true, exportedAt };
    }
    return { payload: snapshot, encrypted: false, exportedAt };
}

// unwrap a stored/remote payload, decrypting when it is an encrypted envelope
async function parseBackupPayload(payload, passwordOverride) {
    if (isEncryptedEnvelope(payload)) {
        const cfg = await getSyncConfig();
        const passphrase = passwordOverride || cfg.backupPassword;
        if (!passphrase) throw new Error('encrypted backup requires a passphrase');
        return decryptJson(payload, passphrase);
    }
    return payload;
}

// keep at most `keep` files in Drive, deleting the oldest beyond the limit
async function pruneDriveBackups(token, keep) {
    const q = encodeURIComponent(`name contains '${DRIVE_BACKUP_FILE_PREFIX}' and mimeType = 'application/json' and trashed = false`);
    const res = await driveApiFetch(`files?q=${q}&orderBy=createdTime desc&pageSize=50&fields=files(id,createdTime)`, token);
    if (!res.ok) return;
    const data = await res.json();
    const files = data.files || [];
    for (const file of files.slice(keep)) {
        await driveApiFetch(`files/${file.id}`, token, { method: 'DELETE' }).catch(() => {});
    }
}

// local rolling snapshot history (offline safety net + quick restore)
async function saveLocalSnapshot(payload) {
    const stored = await chrome.storage.local.get(LOCAL_BACKUP_HISTORY_KEY);
    const history = Array.isArray(stored[LOCAL_BACKUP_HISTORY_KEY]) ? stored[LOCAL_BACKUP_HISTORY_KEY] : [];
    history.unshift({ at: getNowIso(), payload });
    await chrome.storage.local.set({ [LOCAL_BACKUP_HISTORY_KEY]: history.slice(0, MAX_LOCAL_BACKUPS) });
}

// ---------------------------------------------------------------------------
// snapshot building (reuses the same on-disk shape as the manual export)
// ---------------------------------------------------------------------------
async function buildBackupSnapshot() {
    const folderId = await getSpeedDialFolderId();

    const snapshot = {
        yasd: {
            version: 3,
            bookmarks: [],
            folders: [],
            settings: {},
            wallpaperSrc: 'img/bg.jpg',
            dials: [],
            exportedAt: getNowIso(),
        }
    };

    const [root] = await chrome.bookmarks.getSubTree(folderId).catch(() => []);
    const children = root?.children || [];

    function exportNodes(nodes, parentFolderId = null) {
        for (const node of nodes || []) {
            if (node.url) {
                snapshot.yasd.bookmarks.push({
                    id: node.id,
                    title: node.title,
                    url: node.url,
                    index: node.index,
                    folderid: parentFolderId || folderId
                });
            } else {
                snapshot.yasd.folders.push({
                    id: node.id,
                    title: node.title,
                    index: node.index,
                    parentFolderid: parentFolderId
                });
                exportNodes(node.children || [], node.id);
            }
        }
    }
    exportNodes(children);

    const items = await chrome.storage.local.get(null);
    for (const [key, value] of Object.entries(items || {})) {
        if (key === 'settings') {
            snapshot.yasd.settings = { ...value };
        } else if (key === 'wallpaperSrc') {
            snapshot.yasd.wallpaperSrc = value || 'img/bg.jpg';
        } else if (key.startsWith('http') || key.startsWith('file:') || key.startsWith('chrome:')) {
            const thumbnails = [];
            const thumbnail = getSelectedThumbnail(value);
            if (thumbnail) thumbnails.push(thumbnail);
            snapshot.yasd.dials.push({
                [key]: {
                    thumbnails,
                    thumbIndex: 0,
                    bgColor: value.bgColor
                }
            });
        }
    }

    return snapshot;
}

// ---------------------------------------------------------------------------
// Google Drive OAuth + REST helpers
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

async function revokeDriveAccessToken() {
    return new Promise((resolve) => {
        chrome.identity.getAuthToken({ interactive: false }, token => {
            if (token) {
                chrome.identity.removeCachedAuthToken({ token }, () => resolve());
            } else {
                resolve();
            }
        });
    });
}

async function driveApiFetch(path, token, options = {}) {
    const res = await fetch(`https://www.googleapis.com/drive/v3/${path}`, {
        ...options,
        headers: {
            'Authorization': `Bearer ${token}`,
            ...(options.headers || {}),
        }
    });
    return res;
}

// find (or create) the app-scoped backup folder, so uploads never touch other files
async function ensureDriveBackupFolder(token) {
    const q = encodeURIComponent(`name = '${DRIVE_BACKUP_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
    const list = await driveApiFetch(`files?q=${q}&pageSize=1&fields=files(id,name)`, token);
    if (!list.ok) throw new Error(`drive list failed: ${list.status}`);

    const data = await list.json();
    if (data.files && data.files.length) return data.files[0].id;

    const create = await driveApiFetch('files', token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            name: DRIVE_BACKUP_FOLDER_NAME,
            mimeType: 'application/vnd.google-apps.folder',
        })
    });
    if (!create.ok) throw new Error(`drive folder create failed: ${create.status}`);
    const folder = await create.json();
    return folder.id;
}

async function uploadPayloadToDrive(payload, exportedAt) {
    const token = await getDriveAccessToken(true);
    const folderId = await ensureDriveBackupFolder(token);
    const cfg = await getSyncConfig();

    const filename = `${DRIVE_BACKUP_FILE_PREFIX}${String(exportedAt).replace(/[:.]/g, '-')}.json`;
    const metadata = {
        name: filename,
        mimeType: 'application/json',
        parents: [folderId],
    };
    const body = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', body);

    const res = await driveApiFetch('files?uploadType=multipart', token, {
        method: 'POST',
        body: form,
    });
    if (!res.ok) throw new Error(`drive upload failed: ${res.status}`);

    // versioning: drop the oldest backups beyond the configured retention window
    await pruneDriveBackups(token, Math.max(1, Number(cfg.keepBackups) || 5));
    return res.json();
}

async function listDriveBackups() {
    try {
        const token = await getDriveAccessToken(false);
        const q = encodeURIComponent(`name contains '${DRIVE_BACKUP_FILE_PREFIX}' and mimeType = 'application/json' and trashed = false`);
        const res = await driveApiFetch(`files?q=${q}&orderBy=createdTime desc&pageSize=20&fields=files(id,name,createdTime,size)`, token);
        if (!res.ok) throw new Error(`drive list failed: ${res.status}`);
        const data = await res.json();
        return { ok: true, files: data.files || [] };
    } catch (err) {
        return { ok: false, authorized: false, error: String(err.message || err) };
    }
}

async function downloadDriveBackup(fileId, token) {
    const res = await driveApiFetch(`files/${fileId}?alt=media`, token);
    if (!res.ok) throw new Error(`drive download failed: ${res.status}`);
    return res.text();
}

// ---------------------------------------------------------------------------
// restore: apply a snapshot without clobbering unrelated bookmarks
// ---------------------------------------------------------------------------
async function applySnapshotToBookmarks(snapshot) {
    const yasd = snapshot.yasd || {};
    const folderId = await getSpeedDialFolderId();

    // 1. restore folders, remembering new ids by their old id
    const folderIdMap = new Map();
    const folders = (yasd.folders || []).sort((a, b) => (a.index || 0) - (b.index || 0));
    for (const folder of folders) {
        const created = await chrome.bookmarks.create({ parentId: folderId, title: folder.title });
        folderIdMap.set(folder.id, created.id);
    }

    // 2. restore bookmarks, avoiding duplicates that already exist under the root
    const [existingRoot] = await chrome.bookmarks.getSubTree(folderId);
    const existingUrls = new Set((existingRoot?.children || []).filter(n => n.url).map(n => n.url));

    for (const bm of (yasd.bookmarks || [])) {
        if (existingUrls.has(bm.url)) continue;
        const parent = bm.folderid && folderIdMap.has(bm.folderid) ? folderIdMap.get(bm.folderid) : folderId;
        await chrome.bookmarks.create({ parentId: parent, title: bm.title, url: bm.url });
    }

    // 3. restore settings + wallpaper + thumbnails (settings replace; thumbnails merge)
    if (yasd.settings && typeof yasd.settings === 'object') {
        await chrome.storage.local.set({ settings: yasd.settings });
    }
    if (yasd.wallpaperSrc) {
        await chrome.storage.local.set({ wallpaperSrc: yasd.wallpaperSrc });
    }
    const thumbUpdates = {};
    for (const dial of (yasd.dials || [])) {
        const [url, data] = Object.entries(dial)[0];
        if (url && data && data.thumbnails && data.thumbnails.length) {
            thumbUpdates[url] = { thumbnail: data.thumbnails[0], bgColor: data.bgColor };
        }
    }
    if (Object.keys(thumbUpdates).length) {
        await chrome.storage.local.set(thumbUpdates);
    }

    return { ok: true };
}

// ---------------------------------------------------------------------------
// backup orchestrators
// ---------------------------------------------------------------------------
async function runBackupNow(opts = {}) {
    try {
        const snapshot = await buildBackupSnapshot();
        const { payload, encrypted, exportedAt } = await prepareBackupPayload(snapshot);
        const meta = { at: getNowIso(), uploaded: false, encrypted };

        // always keep a local rolling snapshot first (offline safety net)
        await saveLocalSnapshot(payload);

        // attempt Drive upload when authorized (or when the user asked to connect)
        try {
            const token = await getDriveAccessToken(false);
            await uploadPayloadToDrive(payload, exportedAt);
            meta.uploaded = true;
        } catch (err) {
            meta.uploaded = false;
            meta.error = String(err.message || err);
        }

        await chrome.storage.local.set({ [LAST_BACKUP_KEY]: meta });

        // when Drive is unavailable, fall back to downloading the file so the
        // backup still leaves the browser (e.g. into a synced folder / Drive desktop)
        if (!meta.uploaded) {
            await downloadBackupFile(payload, exportedAt);
            meta.downloaded = true;
        }

        await broadcastToNewtab({ type: 'syncStatus', data: await getSyncStatus() });
        return { ok: true, ...meta };
    } catch (err) {
        return { ok: false, error: String(err.message || err) };
    }
}

async function downloadBackupFile(payload, exportedAt) {
    const filename = `yasd-export-${String(exportedAt).slice(0, 10)}.json`;
    const dataUrl = 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(payload));
    await chrome.downloads.download({ url: dataUrl, filename, saveAs: false });
}

async function maybeRunAutoBackup() {
    const stored = await chrome.storage.local.get(SYNC_SETTINGS_KEY);
    const cfg = { ...SYNC_DEFAULTS, ...(stored[SYNC_SETTINGS_KEY] || {}) };
    if (!cfg.autoBackup) return;
    await runBackupNow();
}

// ---------------------------------------------------------------------------
// settings / sync state
// ---------------------------------------------------------------------------
async function setAutoBackup(data = {}) {
    const stored = await chrome.storage.local.get(SYNC_SETTINGS_KEY);
    const cfg = { ...SYNC_DEFAULTS, ...(stored[SYNC_SETTINGS_KEY] || {}), ...data };
    await chrome.storage.local.set({ [SYNC_SETTINGS_KEY]: cfg });
    await setupBackgroundSchedules();
    // mirror policy into sync storage so other devices inherit it — but never the
    // raw passphrase, which stays device-local (and only encrypted data roams)
    const { backupPassword, ...syncable } = cfg;
    await chrome.storage.sync.set({ yasdSyncSettings: syncable });
    return { ok: true, cfg };
}

async function connectDrive() {
    try {
        const token = await getDriveAccessToken(true);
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
    const stored = await chrome.storage.local.get([SYNC_SETTINGS_KEY, LAST_BACKUP_KEY, LAST_SYNC_PULL_KEY]);
    const cfg = { ...SYNC_DEFAULTS, ...(stored[SYNC_SETTINGS_KEY] || {}) };
    const lastBackup = stored[LAST_BACKUP_KEY] || null;
    const lastSyncPull = stored[LAST_SYNC_PULL_KEY] || null;

    let authorized = false;
    try {
        await getDriveAccessToken(false);
        authorized = true;
    } catch (err) { /* not authorized */ }

    return { ok: true, cfg, authorized, lastBackup, lastSyncPull };
}

async function restoreBackupFromDrive(data = {}) {
    try {
        const token = await getDriveAccessToken(true);
        const fileId = data.fileId;
        if (!fileId) throw new Error('missing fileId');
        const text = await downloadDriveBackup(fileId, token);
        const payload = JSON.parse(text);
        const snapshot = await parseBackupPayload(payload, data.password);
        await applySnapshotToBookmarks(snapshot);
        await chrome.storage.local.set({ [LAST_SYNC_PULL_KEY]: { at: getNowIso(), fileId } });
        refreshOpen();
        await broadcastToNewtab({ type: 'syncStatus', data: await getSyncStatus() });
        return { ok: true };
    } catch (err) {
        return { ok: false, error: String(err.message || err) };
    }
}

async function listLocalBackups() {
    const stored = await chrome.storage.local.get(LOCAL_BACKUP_HISTORY_KEY);
    const history = Array.isArray(stored[LOCAL_BACKUP_HISTORY_KEY]) ? stored[LOCAL_BACKUP_HISTORY_KEY] : [];
    return { ok: true, backups: history.map((item, i) => ({ index: i, at: item.at })) };
}

async function restoreLocalBackup(data = {}) {
    try {
        const stored = await chrome.storage.local.get(LOCAL_BACKUP_HISTORY_KEY);
        const history = Array.isArray(stored[LOCAL_BACKUP_HISTORY_KEY]) ? stored[LOCAL_BACKUP_HISTORY_KEY] : [];
        const index = data.index === undefined ? 0 : Number(data.index);
        const item = history[index];
        if (!item) throw new Error('backup not found');
        const snapshot = await parseBackupPayload(item.payload, data.password);
        await applySnapshotToBookmarks(snapshot);
        refreshOpen();
        return { ok: true };
    } catch (err) {
        return { ok: false, error: String(err.message || err) };
    }
}

// startup pull: if autoSync is on, restore the newest remote snapshot when it is
// newer than our last local backup (bookmarks merge; settings + thumbnails apply)
async function maybeAutoSyncFromDrive() {
    const stored = await chrome.storage.local.get(SYNC_SETTINGS_KEY);
    const cfg = { ...SYNC_DEFAULTS, ...(stored[SYNC_SETTINGS_KEY] || {}) };
    if (!cfg.autoSync) return;

    const list = await listDriveBackups();
    if (!list.ok || !list.files || !list.files.length) return;

    const newest = list.files[0];
    const lastPull = await chrome.storage.local.get(LAST_SYNC_PULL_KEY);
    if (lastPull[LAST_SYNC_PULL_KEY] && lastPull[LAST_SYNC_PULL_KEY].fileId === newest.id) return;

    const token = await getDriveAccessToken(false);
    const text = await downloadDriveBackup(newest.id, token);
    const payload = JSON.parse(text);
    const snapshot = await parseBackupPayload(payload);
    await applySnapshotToBookmarks(snapshot);
    await chrome.storage.local.set({ [LAST_SYNC_PULL_KEY]: { at: getNowIso(), fileId: newest.id } });
    refreshOpen();
}

// ---------------------------------------------------------------------------
// alarms
// ---------------------------------------------------------------------------
async function handleAlarm(alarm) {
    switch (alarm.name) {
        case 'yasd-auto-backup':
            await maybeRunAutoBackup();
            break;
        case 'yasd-wallpaper-rotate':
            await rotateWallpaperNow({ silent: true });
            break;
        case 'yasd-startup-sync':
            await maybeAutoSyncFromDrive();
            break;
    }
}

async function setupBackgroundSchedules() {
    const stored = await chrome.storage.local.get([SYNC_SETTINGS_KEY, WALLPAPER_ROTATE_KEY]);
    const cfg = { ...SYNC_DEFAULTS, ...(stored[SYNC_SETTINGS_KEY] || {}) };

    // auto-backup alarm
    await chrome.alarms.clear('yasd-auto-backup');
    if (cfg.autoBackup) {
        chrome.alarms.create('yasd-auto-backup', {
            periodInMinutes: Math.max(1, Number(cfg.autoBackupIntervalMinutes) || 60 * 24),
        });
    }

    // wallpaper rotation alarm
    const rotate = stored[WALLPAPER_ROTATE_KEY] || {};
    await chrome.alarms.clear('yasd-wallpaper-rotate');
    if (rotate.enabled) {
        const minutes = ({ hourly: 60, daily: 60 * 24, newtab: 0 })[rotate.interval] || 60 * 24;
        if (minutes > 0) {
            chrome.alarms.create('yasd-wallpaper-rotate', { periodInMinutes: minutes });
        }
    }

    // one-shot startup sync (runs shortly after launch)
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
