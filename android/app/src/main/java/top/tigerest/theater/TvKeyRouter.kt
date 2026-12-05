package top.tigerest.theater

import android.view.KeyEvent

/** Where the remote's key should go. */
enum class TvSurface { WEB, PLAYER }

/** What the client should do with a remote key press. */
enum class TvCommand {
    /** Leave the key to the native focus system. */
    IGNORE,
    /** Swallow the key without acting on it. */
    CONSUME,
    /** Forward a spatial move to the page focus layer. */
    FORWARD_MOVE,
    /** Forward "activate the focused element" to the page focus layer. */
    FORWARD_ACTIVATE,
    PLAYER_SHOW_CONTROLS,
    PLAYER_TOGGLE_PLAYBACK,
    PLAYER_SEEK,
    PLAYER_NEXT_EPISODE,
    PLAYER_PREVIOUS_EPISODE,
    PLAYER_STOP
}

data class TvDecision(val command: TvCommand, val direction: String = "", val repeat: Boolean = false, val deltaMs: Long = 0L)

/**
 * Maps remote keys onto client actions.
 *
 * Kept free of Android framework calls beyond the inlined key-code constants so
 * the whole mapping is covered by JVM unit tests, and so the policy can be read
 * in one place.
 *
 * Player controls own their own focus navigation: once the control bar is visible
 * left/right/up/down/enter belong to the native views, so the router leaves them
 * alone. While the bar is hidden the same keys drive the player directly, which
 * is what a viewer expects from a remote.
 */
object TvKeyRouter {
    const val SEEK_STEP_MS = 10_000L

    private val ACTIVATE = setOf(KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER)

    /**
     * A remote press arrives as a down edge and an up edge. Only the down edge may
     * act, or one press moves the focus twice (measured on the X96Max Plus Ultra);
     * the up edge is swallowed instead so it cannot leak into the page and scroll.
     */
    fun route(action: Int, keyCode: Int, repeatCount: Int, surface: TvSurface, controlsVisible: Boolean): TvDecision {
        val decision = routeDown(keyCode, repeatCount, surface, controlsVisible)
        if (action == KeyEvent.ACTION_DOWN) return decision
        return if (decision.command == TvCommand.IGNORE) decision else TvDecision(TvCommand.CONSUME)
    }

    private fun routeDown(keyCode: Int, repeatCount: Int, surface: TvSurface, controlsVisible: Boolean): TvDecision {
        val repeat = repeatCount > 0
        if (repeat && keyCode in ACTIVATE) return TvDecision(TvCommand.CONSUME)
        when (keyCode) {
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_MEDIA_PLAY, KeyEvent.KEYCODE_MEDIA_PAUSE ->
                return TvDecision(TvCommand.PLAYER_TOGGLE_PLAYBACK)
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD ->
                return TvDecision(TvCommand.PLAYER_SEEK, deltaMs = SEEK_STEP_MS)
            KeyEvent.KEYCODE_MEDIA_REWIND ->
                return TvDecision(TvCommand.PLAYER_SEEK, deltaMs = -SEEK_STEP_MS)
            KeyEvent.KEYCODE_MEDIA_NEXT ->
                return TvDecision(TvCommand.PLAYER_NEXT_EPISODE)
            KeyEvent.KEYCODE_MEDIA_PREVIOUS ->
                return TvDecision(TvCommand.PLAYER_PREVIOUS_EPISODE)
            KeyEvent.KEYCODE_MEDIA_STOP ->
                return TvDecision(TvCommand.PLAYER_STOP)
        }
        if (surface == TvSurface.PLAYER) {
            if (controlsVisible) {
                // The visible control bar handles its own navigation.
                return TvDecision(TvCommand.IGNORE)
            }
            return when (keyCode) {
                KeyEvent.KEYCODE_DPAD_LEFT -> TvDecision(TvCommand.PLAYER_SEEK, deltaMs = -SEEK_STEP_MS)
                KeyEvent.KEYCODE_DPAD_RIGHT -> TvDecision(TvCommand.PLAYER_SEEK, deltaMs = SEEK_STEP_MS)
                // Up/down reveal the control bar; the confirm key plays and pauses,
                // which is what a viewer expects from the middle button of a remote.
                KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN -> TvDecision(TvCommand.PLAYER_SHOW_CONTROLS)
                in ACTIVATE -> TvDecision(TvCommand.PLAYER_TOGGLE_PLAYBACK)
                else -> TvDecision(TvCommand.IGNORE)
            }
        }
        val direction = when (keyCode) {
            KeyEvent.KEYCODE_DPAD_LEFT -> "left"
            KeyEvent.KEYCODE_DPAD_RIGHT -> "right"
            KeyEvent.KEYCODE_DPAD_UP -> "up"
            KeyEvent.KEYCODE_DPAD_DOWN -> "down"
            else -> null
        }
        if (direction != null) return TvDecision(TvCommand.FORWARD_MOVE, direction = direction, repeat = repeat)
        if (keyCode in ACTIVATE) return TvDecision(TvCommand.FORWARD_ACTIVATE, repeat = repeat)
        if (keyCode == KeyEvent.KEYCODE_TAB || keyCode == KeyEvent.KEYCODE_SPACE)
        // Tab/space stay native: dialogs and text fields use them for their own
        // focus traps and activation.
            return TvDecision(TvCommand.IGNORE)
        return TvDecision(TvCommand.IGNORE)
    }
}
