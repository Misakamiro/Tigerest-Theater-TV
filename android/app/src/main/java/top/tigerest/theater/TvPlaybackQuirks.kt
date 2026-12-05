package top.tigerest.theater

import android.os.Build

object TvPlaybackQuirks {
    val blackDebandOutput: Boolean get() = BuildConfig.TIGEREST_TV &&
        Build.HARDWARE.equals("amlogic",true) && Build.BOARD.equals("ohm",true) &&
        Build.MODEL.equals("X96Max_Plus_Ultra",true)
}
