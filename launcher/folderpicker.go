package main

import (
	"errors"
	"time"
)

// The folder dialog the player picks a data folder in (dataapi.go): the system's own. On Windows it is shown by a
// copy of the launcher started for that alone (pickFolderArg), so a dialog that goes wrong can't take the running
// launcher, and the game's session, with it.

// errNoDialog: the system has no folder dialog the launcher can show (Linux without zenity or kdialog); the game
// then asks for the folder's path instead
var errNoDialog = errors.New("no folder dialog here")

// pickFolderArg starts the launcher as the folder dialog alone: `LibreCorsa --pick-folder-dialog <start>` prints the
// folder picked, or exits 1 when the dialog was cancelled
const pickFolderArg = "--pick-folder-dialog"

// folderDialogPrompt is the dialog's title
const folderDialogPrompt = "Choose where LibreCorsa keeps its data"

// pickTimeout is how long the folder dialog waits for the player
const pickTimeout = 10 * time.Minute
