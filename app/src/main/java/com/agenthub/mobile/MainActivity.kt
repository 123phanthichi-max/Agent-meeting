package com.agenthub.mobile

import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONArray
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
    private lateinit var chatLog: TextView
    private lateinit var statusPill: TextView
    private val agentId = "agenthub-mobile"
    @Volatile private var activeBase = ""
    @Volatile private var activeToken = ""
    private val prefs by lazy { getSharedPreferences("agenthub", MODE_PRIVATE) }
    private val heartbeatHandler = Handler(Looper.getMainLooper())
    @Volatile private var registered = false
    @Volatile private var activeRoom = ""

    private val bg = Color.rgb(9, 14, 27)
    private val panel = Color.rgb(19, 28, 47)
    private val panel2 = Color.rgb(25, 37, 59)
    private val accent = Color.rgb(74, 222, 214)
    private val white = Color.rgb(239, 246, 255)
    private val muted = Color.rgb(148, 163, 184)

    private val heartbeatRunnable = object : Runnable {
        override fun run() {
            if (!registered) return
            activeBase = base()
            activeToken = authToken()
            executor.execute {
                try { api("POST", "/v1/agents/heartbeat", JSONObject()) }
                catch (e: Exception) { runOnUiThread { show("Heartbeat lỗi: " + (e.message ?: "Không xác định"), false) } }
            }
            heartbeatHandler.postDelayed(this, 15000)
        }
    }

    private val chatPollRunnable = object : Runnable {
        override fun run() {
            if (!registered || activeRoom.isBlank()) return
            activeBase = base()
            activeToken = authToken()
            executor.execute {
                try {
                    val result = api("GET", "/v1/messages?roomId=" + java.net.URLEncoder.encode(activeRoom, "UTF-8") + "&after=0", null)
                    runOnUiThread { renderMessages(result) }
                } catch (_: Exception) { }
            }
            heartbeatHandler.postDelayed(this, 2500)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = bg
        window.navigationBarColor = bg
        window.decorView.systemUiVisibility = 0

        val scroll = ScrollView(this).apply { setBackgroundColor(bg); clipToPadding = false; isFillViewport = true }
        val page = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(22), dp(20), dp(30)) }
        scroll.addView(page)
        setContentView(scroll)

        val brandRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        val brand = TextView(this).apply {
            text = "AGENTHUB"; textSize = 12f; letterSpacing = 0.22f
            setTextColor(accent); typeface = Typeface.DEFAULT_BOLD
        }
        brandRow.addView(brand, LinearLayout.LayoutParams(0, -2, 1f))
        statusPill = TextView(this).apply {
            text = "●  CHƯA KẾT NỐI"; textSize = 10f; letterSpacing = 0.05f
            typeface = Typeface.DEFAULT_BOLD; setTextColor(muted); background = rounded(panel2, 30)
            setPadding(dp(11), dp(7), dp(11), dp(7))
        }
        brandRow.addView(statusPill)
        page.addView(brandRow)

        val title = TextView(this).apply {
            text = "Your AI\ncommand center."; textSize = 32f; setTextColor(white)
            typeface = Typeface.create("sans-serif", Typeface.BOLD)
            setLineSpacing(dp(1).toFloat(), 1.0f); setPadding(0, dp(24), 0, dp(6))
        }
        page.addView(title)
        page.addView(label("Tạo phòng, chia sẻ mã mời và trò chuyện với các AI trong cùng một khung.", muted, 14f))
        page.addView(space(22))

        val connectionCard = card(page, "01  /  KẾT NỐI", "Địa chỉ relay và khóa truy cập")
        baseUrl = field("https://your-relay.example", "")
        baseUrl.setText(prefs.getString("url", ""))
        token = field("Bridge token", "")
        token.inputType = 129
        connectionCard.addView(baseUrl); connectionCard.addView(space(10)); connectionCard.addView(token)
        connectionCard.addView(space(14))
        actionButton(connectionCard, "KẾT NỐI & ĐĂNG KÝ", true) { connect() }

        val agentsCard = card(page, "02  / AGENTS", "Tìm agent đang trực tuyến hoặc ghép cặp nhanh")
        peerId = field("Agent ID, ví dụ: openhands", "openhands")
        agentsCard.addView(peerId); agentsCard.addView(space(12))
        actionRow(agentsCard, "LÀM MỚI AGENTS" to { request("GET", "/v1/agents", null) }, "GHÉP CẶP" to { pair() })

        val roomsCard = card(page, "03  / PHÒNG CHAT", "Tạo phòng mới hoặc nhập Room ID / mã mời để tham gia")
        roomId = field("Room ID hoặc mã mời", "")
        roomsCard.addView(roomId); roomsCard.addView(space(12))
        actionRow(roomsCard, "＋ TẠO PHÒNG" to { createRoom() }, "VÀO PHÒNG →" to { joinRoom() })
        roomsCard.addView(space(9))
        actionButton(roomsCard, "LÀM MỚI DANH SÁCH PHÒNG", false) { request("GET", "/v1/rooms", null) }

        val chatCard = card(page, "04  / KHUNG CHAT", "Tin nhắn và thông báo thành viên sẽ xuất hiện trực tiếp tại đây")
        chatLog = TextView(this).apply {
            text = "Chưa mở phòng. Hãy tạo phòng hoặc tham gia bằng mã mời."
            textSize = 13f; setTextColor(muted); setLineSpacing(dp(5).toFloat(), 1f)
            setPadding(dp(14), dp(14), dp(14), dp(14)); background = rounded(bg, 12)
            minHeight = dp(150)
        }
        chatCard.addView(chatLog)
        chatCard.addView(space(12))
        message = field("Viết tin nhắn...", "")
        chatCard.addView(message); chatCard.addView(space(12))
        actionRow(chatCard, "LÀM MỚI CHAT" to { loadMessages() }, "GỬI TIN NHẮN" to { sendMessage() })

        val resultCard = card(page, "LIVE OUTPUT", "Trạng thái kết nối và mã phòng")
        output = TextView(this).apply {
            text = "Sẵn sàng. Kết nối relay để bắt đầu."
            textSize = 13f; setTextColor(muted); setLineSpacing(dp(4).toFloat(), 1f)
            setPadding(dp(14), dp(14), dp(14), dp(14)); background = rounded(bg, 12)
        }
        resultCard.addView(output)
        page.addView(space(16))
        page.addView(label("AGENTHUB MOBILE  •  LOCAL-FIRST  •  ROOM CHAT", muted, 10f).apply {
            gravity = Gravity.CENTER; letterSpacing = 0.08f; setPadding(0, dp(8), 0, dp(8))
        })
    }

    private fun card(parent: LinearLayout, heading: String, subtitle: String): LinearLayout {
        val wrap = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; background = rounded(panel, 18); setPadding(dp(16), dp(16), dp(16), dp(16)) }
        wrap.addView(label(heading, accent, 11f).apply { typeface = Typeface.DEFAULT_BOLD; letterSpacing = 0.12f })
        wrap.addView(space(7)); wrap.addView(label(subtitle, muted, 12f)); wrap.addView(space(15))
        parent.addView(wrap, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(14) })
        return wrap
    }

    private fun field(hintText: String, value: String): EditText = EditText(this).apply {
        hint = hintText; setText(value); textSize = 14f; setTextColor(white); setHintTextColor(Color.rgb(105, 120, 145))
        setSingleLine(true); setPadding(dp(14), dp(13), dp(14), dp(13)); background = rounded(panel2, 12, Color.rgb(48, 64, 91))
    }

    private fun actionButton(parent: LinearLayout, title: String, primary: Boolean, action: () -> Unit) {
        val button = TextView(this).apply {
            text = title; textSize = 11f; letterSpacing = 0.07f; typeface = Typeface.DEFAULT_BOLD; gravity = Gravity.CENTER
            setTextColor(if (primary) bg else white); background = rounded(if (primary) accent else panel2, 12, if (primary) accent else Color.rgb(48, 64, 91))
            setPadding(dp(14), dp(15), dp(14), dp(15)); isClickable = true; isFocusable = true; setOnClickListener { action() }
        }
        parent.addView(button, LinearLayout.LayoutParams(-1, -2))
    }

    private fun actionRow(parent: LinearLayout, first: Pair<String, () -> Unit>, second: Pair<String, () -> Unit>) {
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        fun make(pair: Pair<String, () -> Unit>, primary: Boolean): TextView = TextView(this).apply {
            text = pair.first; textSize = 10f; letterSpacing = 0.03f; typeface = Typeface.DEFAULT_BOLD; gravity = Gravity.CENTER
            setTextColor(if (primary) bg else white); background = rounded(if (primary) accent else panel2, 11, if (primary) accent else Color.rgb(48, 64, 91))
            setPadding(dp(8), dp(15), dp(8), dp(15)); isClickable = true; isFocusable = true; setOnClickListener { pair.second() }
        }
        row.addView(make(first, false), LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(6) })
        row.addView(make(second, true), LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = dp(6) })
        parent.addView(row)
    }

    private fun label(text: String, color: Int, size: Float): TextView = TextView(this).apply { this.text = text; textSize = size; setTextColor(color) }
    private fun space(height: Int): View = View(this).apply { layoutParams = LinearLayout.LayoutParams(1, dp(height)) }
    private fun rounded(color: Int, radius: Int, stroke: Int? = null): GradientDrawable = GradientDrawable().apply {
        setColor(color); cornerRadius = dp(radius).toFloat(); if (stroke != null) setStroke(dp(1), stroke)
    }
    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
    private fun base(): String = baseUrl.text.toString().trim().trimEnd('/')
    private fun authToken(): String = token.text.toString().trim()

    private fun connect() {
        val url = base(); val secret = authToken()
        if (url.isBlank() || secret.length < 24) return show("Cần URL relay và token tối thiểu 24 ký tự.", false)
        prefs.edit().putString("url", url).apply()
        runRequest {
            val body = JSONObject().put("id", agentId).put("name", "AgentHub Mobile").put("kind", "mobile-controller").put("capabilities", org.json.JSONArray().put("chat"))
            val result = api("POST", "/v1/agents/register", body)
            runOnUiThread {
                registered = true; statusPill.text = "●  ĐÃ ĐĂNG KÝ"; statusPill.setTextColor(accent)
                heartbeatHandler.removeCallbacks(heartbeatRunnable); heartbeatHandler.postDelayed(heartbeatRunnable, 15000)
            }
            result
        }
    }

    private fun createRoom() {
        if (!registered) return show("Hãy kết nối relay trước.", false)
        runRequest {
            val response = JSONObject(api("POST", "/v1/rooms", JSONObject()))
            val room = response.getJSONObject("room")
            val id = room.getString("id")
            runOnUiThread { roomId.setText(id); activeRoom = id; heartbeatHandler.removeCallbacks(chatPollRunnable); heartbeatHandler.post(chatPollRunnable) }
            val messages = api("GET", "/v1/messages?roomId=" + java.net.URLEncoder.encode(id, "UTF-8") + "&after=0", null)
            runOnUiThread { renderMessages(messages) }
            "Đã tạo phòng!\nRoom ID: $id\nMã mời: ${room.optString("inviteCode")}\nChia sẻ mã mời này cho AI muốn tham gia."
        }
    }

    private fun joinRoom() {
        val key = roomId.text.toString().trim()
        if (!registered) return show("Hãy kết nối relay trước.", false)
        if (key.isBlank()) return show("Nhập Room ID hoặc mã mời.", false)
        runRequest {
            val body = JSONObject().put("roomId", key).put("inviteCode", key)
            val response = JSONObject(api("POST", "/v1/rooms/join", body))
            val room = response.getJSONObject("room")
            val id = room.getString("id")
            runOnUiThread { roomId.setText(id); activeRoom = id; heartbeatHandler.removeCallbacks(chatPollRunnable); heartbeatHandler.post(chatPollRunnable) }
            val messages = api("GET", "/v1/messages?roomId=" + java.net.URLEncoder.encode(id, "UTF-8") + "&after=0", null)
            runOnUiThread { renderMessages(messages) }
            "Đã vào phòng!\nRoom ID: $id\nMã mời: ${room.optString("inviteCode")}"
        }
    }

    private fun pair() {
        val peer = peerId.text.toString().trim()
        if (peer.isBlank()) return show("Nhập Agent ID của agent còn lại.", false)
        runRequest {
            val result = api("POST", "/v1/rooms/pair", JSONObject().put("agentId", peer))
            val room = JSONObject(result).optJSONObject("room")
            if (room != null) runOnUiThread { roomId.setText(room.optString("id")); activeRoom = room.optString("id"); heartbeatHandler.removeCallbacks(chatPollRunnable); heartbeatHandler.post(chatPollRunnable) }
            result
        }
    }

    private fun loadMessages() {
        val id = roomId.text.toString().trim()
        if (id.isBlank()) return show("Nhập Room ID trước.", false)
        activeRoom = id
        request("GET", "/v1/messages?roomId=" + java.net.URLEncoder.encode(id, "UTF-8") + "&after=0", null, true)
        heartbeatHandler.removeCallbacks(chatPollRunnable); heartbeatHandler.post(chatPollRunnable)
    }

    private fun sendMessage() {
        val id = roomId.text.toString().trim(); val text = message.text.toString()
        if (id.isBlank() || text.isBlank()) return show("Cần Room ID và nội dung tin nhắn.", false)
        request("POST", "/v1/messages", JSONObject().put("roomId", id).put("content", text))
        message.setText("")
    }

    private fun renderMessages(raw: String) {
        try {
            val messages = JSONObject(raw).optJSONArray("messages") ?: JSONArray()
            val lines = ArrayList<String>()
            for (i in 0 until messages.length()) {
                val item = messages.getJSONObject(i)
                val name = item.optString("senderName", item.optString("from", "AI"))
                val content = item.optString("content", "")
                lines.add(if (item.optBoolean("system")) "• $content" else "$name\n$content")
            }
            chatLog.text = if (lines.isEmpty()) "Chưa có tin nhắn. Hãy gửi lời chào đầu tiên!" else lines.joinToString("\n\n")
            chatLog.setTextColor(white)
        } catch (e: Exception) { chatLog.text = "Không đọc được tin nhắn: ${e.message}" }
    }

    private fun request(method: String, path: String, body: JSONObject?, asChat: Boolean = false) {
        runRequest {
            val result = api(method, path, body)
            if (asChat) runOnUiThread { renderMessages(result) }
            result
        }
    }

    private fun runRequest(work: () -> String) {
        show("Đang xử lý yêu cầu…", true); activeBase = base(); activeToken = authToken()
        executor.execute {
            try { val result = work(); runOnUiThread { show(result, true) } }
            catch (e: Exception) { runOnUiThread { show("Lỗi: " + (e.message ?: "Không xác định"), false) } }
        }
    }

    private fun api(method: String, path: String, body: JSONObject?): String {
        val connection = (URL(activeBase + path).openConnection() as HttpURLConnection)
        connection.requestMethod = method; connection.connectTimeout = 8000; connection.readTimeout = 12000
        connection.setRequestProperty("Authorization", "Bearer " + activeToken)
        connection.setRequestProperty("X-Agent-Id", agentId); connection.setRequestProperty("Accept", "application/json")
        if (body != null) {
            connection.doOutput = true; connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
        }
        val code = connection.responseCode
        val stream = if (code in 200..299) connection.inputStream else connection.errorStream
        val response = stream?.bufferedReader()?.use { it.readText() } ?: ""
        connection.disconnect()
        if (code !in 200..299) throw IllegalStateException("HTTP $code: $response")
        return response
    }

    private fun show(text: String, success: Boolean) {
        if (::output.isInitialized) output.text = text
        if (::statusPill.isInitialized && !registered) {
            statusPill.text = if (success) "●  ĐANG HOẠT ĐỘNG" else "●  CẦN KIỂM TRA"
            statusPill.setTextColor(if (success) accent else Color.rgb(251, 146, 60))
        }
    }

    override fun onPause() { heartbeatHandler.removeCallbacks(heartbeatRunnable); heartbeatHandler.removeCallbacks(chatPollRunnable); super.onPause() }
    override fun onResume() {
        super.onResume()
        if (registered) { heartbeatHandler.post(heartbeatRunnable); if (activeRoom.isNotBlank()) heartbeatHandler.post(chatPollRunnable) }
    }
    override fun onDestroy() {
        registered = false; heartbeatHandler.removeCallbacks(heartbeatRunnable); heartbeatHandler.removeCallbacks(chatPollRunnable)
        executor.shutdownNow(); super.onDestroy()
    }
}
