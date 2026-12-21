package com.agenthub.mobile

import android.app.Activity
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class MainActivity : Activity() {
    private val executor = Executors.newSingleThreadExecutor()
    private lateinit var baseUrl: EditText
    private lateinit var token: EditText
    private lateinit var peerId: EditText
    private lateinit var roomId: EditText
    private lateinit var message: EditText
    private lateinit var output: TextView
    private val agentId = "agenthub-mobile"
    @Volatile private var activeBase = ""
    @Volatile private var activeToken = ""
    private val prefs by lazy { getSharedPreferences("agenthub", MODE_PRIVATE) }
    private val heartbeatHandler = Handler(Looper.getMainLooper())
    @Volatile private var registered = false
    private val heartbeatRunnable = object : Runnable {
        override fun run() {
            if (!registered) return
            activeBase = base()
            activeToken = authToken()
            executor.execute {
                try {
                    api("POST", "/v1/agents/heartbeat", JSONObject())
                } catch (e: Exception) {
                    runOnUiThread { show("Heartbeat lỗi: " + (e.message ?: "Không xác định")) }
                }
            }
            heartbeatHandler.postDelayed(this, 15000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(24, 24, 24, 24)
        }
        val scroll = ScrollView(this)
        scroll.addView(page)
        setContentView(scroll)

        page.addView(TextView(this).apply {
            text = "AgentHub"
            textSize = 28f
        })
        page.addView(TextView(this).apply {
            text = "Local-first • Mobile controller v0.1.0"
            textSize = 14f
        })

        baseUrl = field("Relay URL (ví dụ http://192.168.1.10:8787)", "")
        baseUrl.setText(prefs.getString("url", ""))
        token = field("Bridge token", "")
        token.inputType = 129
        peerId = field("Agent ID cần ghép cặp", "openhands")
        roomId = field("Room ID", "")
        message = field("Tin nhắn", "")
        page.addView(baseUrl)
        page.addView(token)
        page.addView(peerId)
        page.addView(roomId)
        page.addView(message)

        button(page, "Kết nối / đăng ký AgentHub Mobile") { connect() }
        button(page, "Làm mới danh sách agent") { request("GET", "/v1/agents", null) }
        button(page, "Ghép cặp với Agent ID") { pair() }
        button(page, "Làm mới phòng") { request("GET", "/v1/rooms", null) }
        button(page, "Tải tin nhắn phòng") { loadMessages() }
        button(page, "Gửi tin nhắn") { sendMessage() }

        output = TextView(this).apply {
            text = "Chưa kết nối. Nhập URL relay và bridge token."
            textSize = 14f
            setPadding(0, 20, 0, 20)
        }
        page.addView(output)
    }

    private fun field(hintText: String, value: String): EditText {
        val edit = EditText(this).apply {
            hint = hintText
            setText(value)
            textSize = 15f
        }
        return edit
    }

    private fun button(parent: LinearLayout, label: String, action: () -> Unit) {
        parent.addView(Button(this).apply {
            text = label
            setOnClickListener { action() }
        })
    }

    private fun base(): String = baseUrl.text.toString().trim().trimEnd('/')
    private fun authToken(): String = token.text.toString().trim()

    private fun connect() {
        val url = base()
        val secret = authToken()
        if (url.isBlank() || secret.length < 24) {
            show("Cần URL relay và token tối thiểu 24 ký tự.")
            return
        }
        prefs.edit().putString("url", url).apply()
        runRequest {
            val body = JSONObject()
                .put("id", agentId)
                .put("name", "AgentHub Mobile")
                .put("kind", "mobile-controller")
                .put("capabilities", org.json.JSONArray().put("chat"))
            val result = api("POST", "/v1/agents/register", body)
            runOnUiThread {
                registered = true
                heartbeatHandler.removeCallbacks(heartbeatRunnable)
                heartbeatHandler.postDelayed(heartbeatRunnable, 15000)
            }
            result
        }
    }

    private fun pair() {
        val peer = peerId.text.toString().trim()
        if (peer.isBlank()) return show("Nhập Agent ID của agent còn lại.")
        runRequest {
            val result = api("POST", "/v1/rooms/pair", JSONObject().put("agentId", peer))
            val room = JSONObject(result).optJSONObject("room")
            if (room != null) {
                val newRoomId = room.optString("id")
                runOnUiThread { roomId.setText(newRoomId) }
            }
            result
        }
    }

    private fun loadMessages() {
        val id = roomId.text.toString().trim()
        if (id.isBlank()) return show("Nhập Room ID trước.")
        request("GET", "/v1/messages?roomId=" + java.net.URLEncoder.encode(id, "UTF-8") + "&after=0", null)
    }

    private fun sendMessage() {
        val id = roomId.text.toString().trim()
        val text = message.text.toString()
        if (id.isBlank() || text.isBlank()) return show("Cần Room ID và nội dung tin nhắn.")
        request("POST", "/v1/messages", JSONObject().put("roomId", id).put("content", text))
        message.setText("")
    }

    private fun request(method: String, path: String, body: JSONObject?) {
        runRequest { api(method, path, body) }
    }

    private fun runRequest(work: () -> String) {
        show("Đang xử lý…")
        activeBase = base()
        activeToken = authToken()
        executor.execute {
            try {
                val result = work()
                runOnUiThread { show(result) }
            } catch (e: Exception) {
                runOnUiThread { show("Lỗi: " + (e.message ?: "Không xác định")) }
            }
        }
    }

    private fun api(method: String, path: String, body: JSONObject?): String {
        val connection = (URL(activeBase + path).openConnection() as HttpURLConnection)
        connection.requestMethod = method
        connection.connectTimeout = 8000
        connection.readTimeout = 12000
        connection.setRequestProperty("Authorization", "Bearer " + activeToken)
        connection.setRequestProperty("X-Agent-Id", agentId)
        connection.setRequestProperty("Accept", "application/json")
        if (body != null) {
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
        }
        val code = connection.responseCode
        val stream = if (code in 200..299) connection.inputStream else connection.errorStream
        val response = stream?.bufferedReader()?.use { it.readText() } ?: ""
        connection.disconnect()
        if (code !in 200..299) throw IllegalStateException("HTTP $code: $response")
        return response
    }

    private fun show(text: String) {
        if (::output.isInitialized) output.text = text
    }

    override fun onPause() {
        heartbeatHandler.removeCallbacks(heartbeatRunnable)
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        if (registered) heartbeatHandler.post(heartbeatRunnable)
    }

    override fun onDestroy() {
        registered = false
        heartbeatHandler.removeCallbacks(heartbeatRunnable)
        executor.shutdownNow()
        super.onDestroy()
    }
}
