package com.malikhw47.cheslan

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothClass
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothServerSocket
import android.bluetooth.BluetoothSocket
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.Closeable
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

@SuppressLint("MissingPermission") // every entry point checks hasPerms() first
class BtBridge(private val activity: ComponentActivity) {

    companion object {
        // random-looking but fixed id of the ChesLan service. The last 6 bytes spell "CHSLAN".
        val SERVICE_UUID: UUID = UUID.fromString("6f1d5a4e-7c2b-4c3a-9d0e-4348534c414e")
        private const val SERVICE_NAME = "ChesLan"
        private const val DIAL_ATTEMPTS = 2
    }

    private var webView: WebView? = null
    private val adapter: BluetoothAdapter? =
        (activity.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter

    private val enableLauncher =
        activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
            emitPermission(adapter?.isEnabled == true)
        }

    private val permLauncher =
        activity.registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            afterPermissions()
        }

    private val discoverLauncher =
        activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
            emit(JSONObject().put("type", "discoverable").put("granted", r.resultCode != Activity.RESULT_CANCELED))
        }

    private fun neededPermissions(): Array<String> =
        if (Build.VERSION.SDK_INT >= 31) {
            arrayOf(Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_SCAN)
        } else {
            arrayOf(Manifest.permission.ACCESS_FINE_LOCATION) // needed by discovery on Android 6-11 (location switch must be on too)
        }

    private fun hasPerms(): Boolean = neededPermissions().all {
        ContextCompat.checkSelfPermission(activity, it) == PackageManager.PERMISSION_GRANTED
    }

    private fun afterPermissions() {
        val ad = adapter
        when {
            ad == null || !hasPerms() -> emitPermission(false)
            !ad.isEnabled -> enableLauncher.launch(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE))
            else -> emitPermission(true)
        }
    }

    private fun emitPermission(granted: Boolean) = emit(JSONObject().put("type", "permission").put("granted", granted))

    // UI plumbing

    fun attach(wv: WebView) {
        webView = wv
        wv.addJavascriptInterface(this, "CheslanBt")
    }

    fun shutdown() {
        stopServer()
        stopScanQuiet()
        bridges.values.forEach { closeQuiet(it.server) }
        bridges.clear()
    }

    private fun emit(o: JSONObject) {
        val wv = webView ?: return
        val js = "window.cheslanBtEvent && window.cheslanBtEvent(" + JSONObject.quote(o.toString()) + ")"
        wv.post { wv.evaluateJavascript(js, null) }
    }

    private fun emitError(msg: String) = emit(JSONObject().put("type", "error").put("message", msg))

    // JS interface

    @JavascriptInterface
    fun isSupported(): Boolean =
        adapter != null && activity.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH)

    // asks for runtime permissions, then for bt to be switched on. Result arrives as a permission event. 
    @JavascriptInterface
    fun requestPermissions() {
        activity.runOnUiThread {
            if (adapter == null) emitPermission(false)
            else if (hasPerms()) afterPermissions()
            else permLauncher.launch(neededPermissions())
        }
    }

    private var server: BluetoothServerSocket? = null
    @Volatile private var serverRun = false

    @JavascriptInterface
    fun startServer(gamePort: Int) {
        val ad = adapter ?: return
        if (!hasPerms() || serverRun) return
        serverRun = true
        thread(name = "bt-accept", isDaemon = true) {
            while (serverRun) {
                var ss: BluetoothServerSocket? = null
                try {
                    // insecure = no pairing needed, which is the whole point when playing outside
                    val listening = ad.listenUsingInsecureRfcommWithServiceRecord(SERVICE_NAME, SERVICE_UUID)
                    ss = listening
                    server = listening
                    while (serverRun) {
                        val link = listening.accept() // blocks until somebody connects
                        thread(name = "bt-in", isDaemon = true) { forwardToGame(link, gamePort) }
                    }
                } catch (e: Exception) {
                    if (serverRun) Thread.sleep(1000) // e.g. bt was switched off: try again
                } finally {
                    closeQuiet(ss)
                }
            }
        }
    }

    @JavascriptInterface
    fun stopServer() {
        serverRun = false
        closeQuiet(server)
        server = null
    }

    private fun forwardToGame(link: BluetoothSocket, gamePort: Int) {
        val tcp = try {
            Socket(InetAddress.getByName("127.0.0.1"), gamePort)
        } catch (e: Exception) {
            closeQuiet(link)
            return
        }
        pump(link, tcp)
    }

    // client side: one loopback port per device, each connection to it opens a fresh RFCOMM socket

    private class Bridge(val server: ServerSocket)

    private val bridges = ConcurrentHashMap<String, Bridge>()

    @JavascriptInterface
    fun connect(address: String): Int {
        val ad = adapter ?: return 0
        if (!hasPerms() || !BluetoothAdapter.checkBluetoothAddress(address)) return 0
        bridges[address]?.let { if (!it.server.isClosed) return it.server.localPort }
        val ss = try {
            ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"))
        } catch (e: Exception) {
            return 0
        }
        bridges[address] = Bridge(ss)
        thread(name = "bt-bridge", isDaemon = true) {
            while (!ss.isClosed) {
                val local = try { ss.accept() } catch (e: Exception) { break }
                thread(name = "bt-out", isDaemon = true) { dial(ad, address, local) }
            }
        }
        return ss.localPort
    }

    private fun dial(ad: BluetoothAdapter, address: String, local: Socket) {
        val keepAlive = thread(name = "bt-keepalive", isDaemon = true) {
            try {
                while (true) {
                    Thread.sleep(4000)
                    sendPing(local.getOutputStream())
                }
            } catch (_: Exception) { /* interrupted or socket closed */ }
        }
        fun stopKeepAlive() { keepAlive.interrupt(); keepAlive.join(500) }

        val dev = try { ad.getRemoteDevice(address) } catch (e: Exception) { null }
        var link: BluetoothSocket? = null
        if (dev != null) {
            for (attempt in 1..DIAL_ATTEMPTS) {
                try {
                    ad.cancelDiscovery()
                    val s = dev.createInsecureRfcommSocketToServiceRecord(SERVICE_UUID)
                    s.connect()
                    link = s
                    break
                } catch (e: Exception) {
                    if (attempt < DIAL_ATTEMPTS) Thread.sleep(600)
                }
            }
        }
        stopKeepAlive()
        if (link == null) {
            emitError("Couldn't reach ${dev?.name ?: address} over Bluetooth. Is ChesLan open there with Bluetooth Mode on?")
            closeQuiet(local)
            return
        }
        pump(link, local)
    }

    private fun sendPing(out: OutputStream) {
        val body = "{\"t\":\"ping\"}".toByteArray()
        val frame = ByteArray(4 + body.size)
        frame[3] = body.size.toByte()
        System.arraycopy(body, 0, frame, 4, body.size)
        out.write(frame)
        out.flush()
    }

    // discovery

    private var receiver: BroadcastReceiver? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private val probeQueue = ArrayDeque<BluetoothDevice>()
    private val queued = HashSet<String>()
    private var probing: BluetoothDevice? = null
    private var discoveryDone = false
    private val probeTimeout = Runnable { finishProbe(null) }

    @JavascriptInterface
    fun scan() {
        val ad = adapter ?: return
        if (!hasPerms()) return
        activity.runOnUiThread {
            stopScanInternal(ad)
            // paired devices need no scanning
            probeQueue.clear(); queued.clear(); probing = null; discoveryDone = false
            ad.bondedDevices?.forEach { enqueue(it) }
            val r = object : BroadcastReceiver() {
                override fun onReceive(c: Context, i: Intent) {
                    when (i.action) {
                        BluetoothDevice.ACTION_FOUND -> {
                            val d: BluetoothDevice? = if (Build.VERSION.SDK_INT >= 33) {
                                i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
                            } else {
                                @Suppress("DEPRECATION") i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
                            }
                            if (d != null) enqueue(d)
                        }
                        BluetoothAdapter.ACTION_DISCOVERY_FINISHED -> {
                            discoveryDone = true
                            probeNext()
                        }
                        BluetoothDevice.ACTION_UUID -> {
                            val d: BluetoothDevice? = if (Build.VERSION.SDK_INT >= 33) {
                                i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
                            } else {
                                @Suppress("DEPRECATION") i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
                            }
                            if (d != null && d.address == probing?.address) {
                                @Suppress("DEPRECATION")
                                val raw = i.getParcelableArrayExtra(BluetoothDevice.EXTRA_UUID)
                                finishProbe(raw?.filterIsInstance<ParcelUuid>())
                            }
                        }
                    }
                }
            }
            val filter = IntentFilter().apply {
                addAction(BluetoothDevice.ACTION_FOUND)
                addAction(BluetoothDevice.ACTION_UUID)
                addAction(BluetoothAdapter.ACTION_DISCOVERY_FINISHED)
            }
            ContextCompat.registerReceiver(activity, r, filter, ContextCompat.RECEIVER_EXPORTED)
            receiver = r
            val started = ad.startDiscovery()
            emit(JSONObject().put("type", "scan").put("running", true))
            if (!started) { discoveryDone = true; probeNext() }
        }
    }

    private fun enqueue(d: BluetoothDevice) {
        if (!plausible(d) || !queued.add(d.address)) return
        probeQueue.add(d)
        // paired devices can be checked right away. Others wait for the inquiry to end (SDP while scanning is slow)
        if (d.bondState == BluetoothDevice.BOND_BONDED) probeNext()
    }

    private fun probeNext() {
        if (probing != null) return
        val d = probeQueue.removeFirstOrNull()
        if (d == null) {
            if (discoveryDone) emit(JSONObject().put("type", "scan").put("running", false))
            return
        }
        probing = d
        if (d.fetchUuidsWithSdp()) mainHandler.postDelayed(probeTimeout, 7000) else finishProbe(null)
    }

    private fun finishProbe(uuids: List<ParcelUuid>?) {
        mainHandler.removeCallbacks(probeTimeout)
        val d = probing ?: return
        probing = null
        if (uuids?.any { it.uuid == SERVICE_UUID } == true) report(d, d.bondState == BluetoothDevice.BOND_BONDED)
        probeNext()
    }

    @JavascriptInterface
    fun stopScan() {
        val ad = adapter ?: return
        activity.runOnUiThread {
            stopScanInternal(ad)
            emit(JSONObject().put("type", "scan").put("running", false))
        }
    }

    private fun stopScanInternal(ad: BluetoothAdapter) {
        receiver?.let { try { activity.unregisterReceiver(it) } catch (_: Exception) {} }
        receiver = null
        mainHandler.removeCallbacks(probeTimeout)
        probeQueue.clear(); queued.clear(); probing = null
        if (hasPerms() && ad.isDiscovering) ad.cancelDiscovery()
    }

    private fun stopScanQuiet() { adapter?.let { stopScanInternal(it) } }

    /** so a friend can find the other by scanning */
    @JavascriptInterface
    fun makeDiscoverable() {
        activity.runOnUiThread {
            if (!hasPerms()) return@runOnUiThread
            discoverLauncher.launch(
                Intent(BluetoothAdapter.ACTION_REQUEST_DISCOVERABLE)
                    .putExtra(BluetoothAdapter.EXTRA_DISCOVERABLE_DURATION, 300)
            )
        }
    }

    private fun report(d: BluetoothDevice, bonded: Boolean) {
        if (!plausible(d)) return
        val known = true
        emit(
            JSONObject()
                .put("type", "device")
                .put("name", d.name ?: "")
                .put("address", d.address)
                .put("bonded", bonded)
                .put("known", known)
        )
    }

    /** hide headphones, watches, speakers... unknown classes are kept. */
    private fun plausible(d: BluetoothDevice): Boolean {
        val major = d.bluetoothClass?.majorDeviceClass ?: return true
        return major == BluetoothClass.Device.Major.PHONE ||
            major == BluetoothClass.Device.Major.COMPUTER ||
            major == BluetoothClass.Device.Major.UNCATEGORIZED ||
            major == BluetoothClass.Device.Major.MISC
    }

    private fun pump(link: BluetoothSocket, tcp: Socket) {
        tcp.tcpNoDelay = true
        val closed = AtomicBoolean(false)
        fun closeAll() {
            if (closed.compareAndSet(false, true)) {
                closeQuiet(link)
                closeQuiet(tcp)
            }
        }
        thread(name = "bt-pump-up", isDaemon = true) {
            copy(link.inputStream, tcp.getOutputStream())
            closeAll()
        }
        copy(tcp.getInputStream(), link.outputStream)
        closeAll()
    }

    private fun copy(input: InputStream, output: OutputStream) {
        val buf = ByteArray(4096)
        try {
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                output.write(buf, 0, n)
                output.flush()
            }
        } catch (_: Exception) { /* closed: that's the normal way out */ }
    }

    private fun closeQuiet(c: Closeable?) {
        try { c?.close() } catch (_: Exception) {}
    }
}