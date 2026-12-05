package top.tigerest.theater

import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The remote mapping is the whole contract between the television's key events and
 * the two surfaces (the web page and the native player), so it is asserted
 * exhaustively here rather than on a device.
 */
class TvKeyRouterTest {
    private fun route(keyCode: Int, surface: TvSurface = TvSurface.WEB, controlsVisible: Boolean = false, repeatCount: Int = 0, action: Int = KeyEvent.ACTION_DOWN) =
        TvKeyRouter.route(action, keyCode, repeatCount, surface, controlsVisible)

    /**
     * Measured on the television: acting on both edges of one remote press moved the
     * focus two steps. Only the down edge may act.
     */
    @Test fun onlyTheDownEdgeActsOnAKey() {
        assertEquals(TvDecision(TvCommand.FORWARD_MOVE, direction = "right"), route(KeyEvent.KEYCODE_DPAD_RIGHT, action = KeyEvent.ACTION_DOWN))
        assertEquals(TvCommand.CONSUME, route(KeyEvent.KEYCODE_DPAD_RIGHT, action = KeyEvent.ACTION_UP).command)
        assertEquals(TvCommand.CONSUME, route(KeyEvent.KEYCODE_DPAD_CENTER, action = KeyEvent.ACTION_UP).command)
        assertEquals(TvCommand.CONSUME, route(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, action = KeyEvent.ACTION_UP).command)
        // A key the router does not own stays with the system on both edges.
        assertEquals(TvCommand.IGNORE, route(KeyEvent.KEYCODE_BACK, action = KeyEvent.ACTION_DOWN).command)
        assertEquals(TvCommand.IGNORE, route(KeyEvent.KEYCODE_BACK, action = KeyEvent.ACTION_UP).command)
    }

    @Test fun webDpadMovesTheFocusLayerInFourDirections() {
        assertEquals(TvDecision(TvCommand.FORWARD_MOVE, direction = "left"), route(KeyEvent.KEYCODE_DPAD_LEFT))
        assertEquals(TvDecision(TvCommand.FORWARD_MOVE, direction = "right"), route(KeyEvent.KEYCODE_DPAD_RIGHT))
        assertEquals(TvDecision(TvCommand.FORWARD_MOVE, direction = "up"), route(KeyEvent.KEYCODE_DPAD_UP))
        assertEquals(TvDecision(TvCommand.FORWARD_MOVE, direction = "down"), route(KeyEvent.KEYCODE_DPAD_DOWN))
    }

    @Test fun webConfirmKeysActivateTheFocusedElement() {
        for (key in listOf(KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER))
            assertEquals("key $key", TvDecision(TvCommand.FORWARD_ACTIVATE), route(key))
    }

    @Test fun heldKeysAreMarkedAsRepeats() {
        assertEquals(TvDecision(TvCommand.FORWARD_MOVE, direction = "down", repeat = true), route(KeyEvent.KEYCODE_DPAD_DOWN, repeatCount = 3))
        assertEquals(TvDecision(TvCommand.CONSUME), route(KeyEvent.KEYCODE_DPAD_CENTER, repeatCount = 1))
        assertEquals(TvDecision(TvCommand.CONSUME), route(KeyEvent.KEYCODE_DPAD_CENTER, TvSurface.PLAYER, repeatCount = 1))
    }

    @Test fun webLeavesKeysItDoesNotOwnToTheSystem() {
        for (key in listOf(KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_TAB, KeyEvent.KEYCODE_SPACE, KeyEvent.KEYCODE_A, KeyEvent.KEYCODE_VOLUME_UP))
            assertEquals("key $key", TvCommand.IGNORE, route(key).command)
    }

    // While the controls are hidden the remote drives the player directly; that is
    // the only way to seek without first opening the bar.
    @Test fun hiddenPlayerControlsSeekTenSecondsAndOpenTheBar() {
        assertEquals(TvDecision(TvCommand.PLAYER_SEEK, deltaMs = -10_000), route(KeyEvent.KEYCODE_DPAD_LEFT, TvSurface.PLAYER))
        assertEquals(TvDecision(TvCommand.PLAYER_SEEK, deltaMs = 10_000), route(KeyEvent.KEYCODE_DPAD_RIGHT, TvSurface.PLAYER))
        assertEquals(TvCommand.PLAYER_SHOW_CONTROLS, route(KeyEvent.KEYCODE_DPAD_UP, TvSurface.PLAYER).command)
        assertEquals(TvCommand.PLAYER_SHOW_CONTROLS, route(KeyEvent.KEYCODE_DPAD_DOWN, TvSurface.PLAYER).command)
        // The middle button plays and pauses, like every other television remote.
        assertEquals(TvCommand.PLAYER_TOGGLE_PLAYBACK, route(KeyEvent.KEYCODE_DPAD_CENTER, TvSurface.PLAYER).command)
        assertEquals(TvCommand.PLAYER_TOGGLE_PLAYBACK, route(KeyEvent.KEYCODE_ENTER, TvSurface.PLAYER).command)
    }

    // Once the bar is up its own views own focus navigation: intercepting these
    // would make the buttons and the seek bar unreachable.
    @Test fun visiblePlayerControlsKeepNativeFocusNavigation() {
        for (key in listOf(KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_DPAD_UP,
            KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER))
            assertEquals("key $key", TvCommand.IGNORE, route(key, TvSurface.PLAYER, controlsVisible = true).command)
    }

    @Test fun mediaKeysDriveThePlayerOnEitherSurface() {
        assertEquals(TvCommand.PLAYER_TOGGLE_PLAYBACK, route(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE).command)
        assertEquals(TvCommand.PLAYER_TOGGLE_PLAYBACK, route(KeyEvent.KEYCODE_MEDIA_PLAY).command)
        assertEquals(TvCommand.PLAYER_TOGGLE_PLAYBACK, route(KeyEvent.KEYCODE_MEDIA_PAUSE).command)
        assertEquals(TvDecision(TvCommand.PLAYER_SEEK, deltaMs = 10_000), route(KeyEvent.KEYCODE_MEDIA_FAST_FORWARD))
        assertEquals(TvDecision(TvCommand.PLAYER_SEEK, deltaMs = -10_000), route(KeyEvent.KEYCODE_MEDIA_REWIND))
        assertEquals(TvCommand.PLAYER_NEXT_EPISODE, route(KeyEvent.KEYCODE_MEDIA_NEXT, TvSurface.PLAYER).command)
        assertEquals(TvCommand.PLAYER_PREVIOUS_EPISODE, route(KeyEvent.KEYCODE_MEDIA_PREVIOUS, TvSurface.PLAYER).command)
        assertEquals(TvCommand.PLAYER_STOP, route(KeyEvent.KEYCODE_MEDIA_STOP, TvSurface.PLAYER).command)
    }

    @Test fun seekStepIsTenSeconds() {
        assertEquals(10_000L, TvKeyRouter.SEEK_STEP_MS)
    }
}
