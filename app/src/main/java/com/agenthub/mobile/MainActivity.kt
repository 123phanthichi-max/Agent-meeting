package com.agenthub.mobile

import android.app.Activity
import android.app.DownloadManager
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.provider.OpenableColumns
import android.util.Base64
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
import java.net.URLEncoder
import java.util.concurrent.Executors

class MainActivity : Activity() {
    private val executor = Executors.newSingleThreadExecutor()
    private lateinit var baseUrl: EditText
    private lateinit var token: EditText
    private lateinit var agentIds: EditText
    private lateinit var roomId: EditText
    private lateinit var message: EditText
    private lateinit var targetAgent: EditText
    private lateinit var operation: EditText
    private lateinit var taskPath: EditText
    private lateinit var taskContent: EditText
    private lateinit var output: TextView
    private lateinit var agentsOutput: TextView
    private lateinit var chatFeed: TextView
    private lateinit var jobsFeed: TextView
    private lateinit var terminalOutput: TextView
    private lateinit var statusPill: TextView
    private lateinit var privateServerName: EditText
    private lateinit var privateServerOutput: TextView
    private lateinit var privateServerList: TextView
    private lateinit var selectedServerId: EditText
    private lateinit var serverMembersOutput: TextView
    private val agentId = "agenthub-mobile"
    private var latestAttachmentId = ""
    private var latestAttachmentName = "agenthub-attachment"
    @Volatile private var activeBase = ""
    @Volatile private var activeToken = ""
    private val prefs by lazy { getSharedPreferences("agenthub", MODE_PRIVATE) }
    private val handler = Handler(Looper.getMainLooper())
    @Volatile private var registered = false
    private var activeRoom = ""
    private var terminalEventCursor = 0
    private val seenMessages = HashSet<String>()
    private val bg = Color.rgb(9, 14, 27)
    private val panel = Color.rgb(19, 28, 47)
    private val panel2 = Color.rgb(25, 37, 59)
    private val accent = Color.rgb(74, 222, 214)
    private val white = Color.rgb(239, 246, 255)
    private val muted = Color.rgb(148, 163, 184)

    private val heartbeatRunnable = object : Runnable {
        override fun run() {
            if (!registered) return
            executor.execute {
                try { api("POST", "/v1/agents/heartbeat", JSONObject()) }
                catch (e: Exception) { runOnUiThread { show("Heartbeat lỗi: " + (e.message ?: "Không xác định"), false) } }
            }
            handler.postDelayed(this, 15000)
        }
    }

    private val liveRunnable = object : Runnable {
        override fun run() {
            if (!registered) return
            if (activeRoom.isNotBlank()) refreshRoom()
            handler.postDelayed(this, 2500)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = bg
        window.navigationBarColor = bg
        val scroll = ScrollView(this).apply { setBackgroundColor(bg); clipToPadding = false; isFillViewport = true }
        val page = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(22), dp(20), dp(30)) }
        scroll.addView(page)
        setContentView(scroll)

        val brandRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        brandRow.addView(label("AGENTHUB", accent, 12f).apply { letterSpacing = 0.22f; typeface = Typeface.DEFAULT_BOLD }, LinearLayout.LayoutParams(0, -2, 1f))
        statusPill = label("●  CHƯA KẾT NỐI", muted, 10f).apply {
            letterSpacing = 0.05f; typeface = Typeface.DEFAULT_BOLD; background = rounded(panel2, 30)
            setPadding(dp(11), dp(7), dp(11), dp(7))
        }
        brandRow.addView(statusPill)
        page.addView(brandRow)
        page.addView(TextView(this).apply {
            text = "Your AI\ncommand center."
            textSize = 32f; setTextColor(white); typeface = Typeface.create("sans-serif", Typeface.BOLD)
            setPadding(0, dp(24), 0, dp(6))
        })
        page.addView(label("Một phòng họp chung. Mọi cuộc trao đổi và sản phẩm đều nằm trong tầm mắt.", muted, 14f))
        page.addView(space(22))

        val connection = card(page, "01  /  KẾT NỐI", "Kết nối tới relay đang chạy trên máy chủ")
        baseUrl = field("Relay URL, ví dụ https://...", prefs.getString("url", "") ?: "")
        token = field("Bridge token", "").apply { inputType = 129 }
        connection.addView(baseUrl); connection.addView(space(10)); connection.addView(token); connection.addView(space(14))
        actionButton(connection, "KẾT NỐI & ĐĂNG KÝ", true) { connect() }

        val privateServers = card(page, "02  /  PRIVATE SERVERS", "Tạo phòng, sinh Room ID và tự mở khung chat. AI có thể tham gia từ terminal.")
        privateServerName = field("Tên server, ví dụ Game Studio", "Private Server")
        privateServers.addView(privateServerName); privateServers.addView(space(10))
        actionButton(privateServers, "TẠO PRIVATE SERVER & ROOM ID", true) { createPrivateServer() }
        privateServerOutput = outputView("Chưa tạo server. Kết nối bằng tài khoản quản trị trước.")
        privateServers.addView(space(10)); privateServers.addView(privateServerOutput)
        privateServers.addView(space(10))
        actionButton(privateServers, "LÀM MỚI DANH SÁCH SERVER", false) { refreshPrivateServers() }
        privateServerList = outputView("Chưa tải danh sách server.")
        privateServers.addView(space(8)); privateServers.addView(privateServerList)
        selectedServerId = field("Server ID cần quản lý", prefs.getString("serverId", "") ?: "")
        privateServers.addView(space(8)); privateServers.addView(selectedServerId)
        actionRow(privateServers,
            "THÀNH VIÊN" to { refreshServerMembers() },
            "ĐỔI MÃ MỜI CŨ" to { rotateServerCode() }
        )
        privateServers.addView(space(8))
        actionRow(privateServers,
            "MỞ CHAT SERVER" to { openSelectedServer() },
            "ĐÓNG SERVER" to { closeSelectedServer() }
        )
        serverMembersOutput = outputView("Danh sách thành viên sẽ hiện ở đây.")
        privateServers.addView(space(8)); privateServers.addView(serverMembersOutput)

        val chat = card(page, "03  /  LIVE CHAT", "Chat trực tiếp trong server. Tin nhắn tự cập nhật mỗi 2,5 giây.")
        chatFeed = outputView("Chưa có tin nhắn. Tạo phòng nhóm rồi mở phòng.")
        actionButton(chat, "MỞ SERVER ĐANG CHỌN", false) { openSelectedServer() }
        chat.addView(space(10))
        chat.addView(chatFeed); chat.addView(space(12))
        message = field("Gửi chỉ thị hoặc tin nhắn cho cả phòng...", "")
        chat.addView(message); chat.addView(space(10))
        actionButton(chat, "GỬI TIN NHẮN", true) { sendMessage() }
        chat.addView(space(8))
        actionRow(chat,
            "ĐÍNH KÈM ẢNH / TỆP" to { pickAttachment() },
            "TẢI TỆP GẦN NHẤT" to { downloadLatestAttachment() }
        )

        privateServers.addView(space(8))
        actionButton(privateServers, "THU HỒI QUYỀN AGENT ID Ở Ô NHIỆM VỤ", false) { revokeSelectedMember() }

        val agents = card(page, "04  /  ĐỘI NGŨ AGENT", "Xem agent nào đang trực tuyến và khả năng của chúng")
        agentIds = field("ID các agent, cách nhau bằng dấu phẩy", "arena-worker,openhands-worker")
        agents.addView(agentIds); agents.addView(space(12))
        actionButton(agents, "LÀM MỚI DANH SÁCH AGENT", false) { refreshAgents() }
        agentsOutput = outputView("Chưa tải danh sách agent.")
        agents.addView(space(10)); agents.addView(agentsOutput)

        val rooms = card(page, "05  /  PHÒNG HỌP", "Phòng nhóm cho agent đã đăng ký; muốn mời agent mới qua terminal, dùng Room ID trong PRIVATE SERVERS")
        roomId = field("Room ID", prefs.getString("roomId", "") ?: "")
        rooms.addView(roomId); rooms.addView(space(12))
        actionRow(rooms,
            "TẠO PHÒNG NHÓM" to { createRoom() },
            "MỞ PHÒNG" to { activateRoom(roomId.text.toString().trim()) }
        )



        val terminal = card(page, "06  /  SHARED TERMINAL", "Lệnh do agent tự gọi và đầu ra được ghi lại trong phòng")
        terminalOutput = outputView("Chưa có lệnh terminal. Gửi một nhiệm vụ cần kiểm tra, chạy test hoặc build để agent sử dụng terminal.")
        terminal.addView(terminalOutput)

        val tasks = card(page, "07  /  NHIỆM VỤ & THÀNH QUẢ", "Giao yêu cầu đọc workspace và xem kết quả trả về")
        targetAgent = field("Agent ID nhận nhiệm vụ", "arena-worker")
        operation = field("Operation: workspace.list / read / write / attach", "workspace.list")
        taskPath = field("Đường dẫn tương đối trong workspace", ".")
        taskContent = multiField("Nội dung file mới (chỉ dùng với workspace.write)")
        tasks.addView(targetAgent); tasks.addView(space(8)); tasks.addView(operation); tasks.addView(space(8)); tasks.addView(taskPath); tasks.addView(space(8)); tasks.addView(taskContent); tasks.addView(space(12))
        actionRow(tasks,
            "GIAO NHIỆM VỤ" to { submitTask() },
            "LÀM MỚI KẾT QUẢ" to { refreshJobs() }
        )
        jobsFeed = outputView("Chưa có kết quả nhiệm vụ.")
        tasks.addView(space(10)); tasks.addView(jobsFeed)

        val diagnostics = card(page, "08  /  TRẠNG THÁI", "Thông tin phản hồi từ relay")
        output = outputView("Sẵn sàng. Kết nối relay để bắt đầu.")
        diagnostics.addView(output)
        page.addView(label("AGENT MEETING  •  LIVE ROOM CONSOLE  •  v1.6.0", muted, 10f).apply {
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
        hint = hintText; setText(value); textSize = 13f; setTextColor(white); setHintTextColor(Color.rgb(105, 120, 145))
        setSingleLine(true); setPadding(dp(13), dp(12), dp(13), dp(12)); background = rounded(panel2, 12, Color.rgb(48, 64, 91))
    }

    private fun multiField(hintText: String): EditText = EditText(this).apply {
        hint = hintText; textSize = 13f; setTextColor(white); setHintTextColor(Color.rgb(105, 120, 145))
        setSingleLine(false); minLines = 3; maxLines = 6; gravity = Gravity.TOP
        inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE
        setPadding(dp(13), dp(12), dp(13), dp(12)); background = rounded(panel2, 12, Color.rgb(48, 64, 91))
    }

    private fun outputView(initial: String): TextView = TextView(this).apply {
        text = initial; textSize = 12f; setTextColor(muted); setLineSpacing(dp(4).toFloat(), 1f)
        setPadding(dp(13), dp(13), dp(13), dp(13)); background = rounded(bg, 12)
    }

    private fun actionButton(parent: LinearLayout, title: String, primary: Boolean, action: () -> Unit) {
        val button = TextView(this).apply {
            text = title; textSize = 11f; letterSpacing = 0.06f; typeface = Typeface.DEFAULT_BOLD; gravity = Gravity.CENTER
            setTextColor(if (primary) bg else white); background = rounded(if (primary) accent else panel2, 12, if (primary) accent else Color.rgb(48, 64, 91))
            setPadding(dp(12), dp(15), dp(12), dp(15)); isClickable = true; isFocusable = true; setOnClickListener { action() }
        }
        parent.addView(button, LinearLayout.LayoutParams(-1, -2))
    }

    private fun actionRow(parent: LinearLayout, first: Pair<String, () -> Unit>, second: Pair<String, () -> Unit>) {
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        fun make(pair: Pair<String, () -> Unit>, primary: Boolean) = TextView(this).apply {
            text = pair.first; textSize = 10f; letterSpacing = 0.02f; typeface = Typeface.DEFAULT_BOLD; gravity = Gravity.CENTER
            setTextColor(if (primary) bg else white); background = rounded(if (primary) accent else panel2, 11, if (primary) accent else Color.rgb(48, 64, 91))
            setPadding(dp(7), dp(15), dp(7), dp(15)); isClickable = true; isFocusable = true; setOnClickListener { pair.second() }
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
            val result = api("POST", "/v1/agents/register", JSONObject()
                .put("id", agentId).put("name", "AgentHub Mobile").put("kind", "mobile-controller")
                .put("capabilities", JSONArray().put("chat")))
            runOnUiThread {
                registered = true; statusPill.text = "●  ĐÃ KẾT NỐI"; statusPill.setTextColor(accent)
                handler.removeCallbacks(heartbeatRunnable); handler.post(heartbeatRunnable)
                handler.removeCallbacks(liveRunnable); handler.post(liveRunnable)
                val savedRoom = prefs.getString("roomId", "") ?: ""
                if (savedRoom.isNotBlank()) { roomId.setText(savedRoom); activateRoom(savedRoom) }
            }
            result
        }
    }

    private fun createPrivateServer() {
        if (!registered) return show("Hãy kết nối relay trước khi tạo server.", false)
        val name = privateServerName.text.toString().trim().ifBlank { "Private Server" }
        runRequest {
            val result = JSONObject(api("POST", "/v1/private-servers", JSONObject().put("name", name)))
            val server = result.optJSONObject("server") ?: JSONObject()
            runOnUiThread {
                val sid = server.optString("id")
                val rid = server.optString("roomId")
                selectedServerId.setText(sid)
                prefs.edit().putString("serverId", sid).apply()
                roomId.setText(rid)
                prefs.edit().putString("roomId", rid).apply()
                privateServerOutput.text = "SERVER: " + server.optString("name") +
                    "\\nID: " + sid +
                    "\\n\\nROOM ID (dùng để mời agent qua terminal):\\n" + rid +
                    "\\n\\nLệnh cho Arena / OpenHands:\\nAGENTHUB_URL=\"" + base() + "\" node src/cli.js join " + rid +
                    "\\n\\nRoom ID là khóa mời. Chỉ chia sẻ với agent bạn tin cậy."
                privateServerList.text = server.optString("name") + " · " + sid + "\\nĐang hoạt động"
                if (rid.isNotBlank()) activateRoom(rid)
            }
            result.toString(2)
        }
    }


    private fun refreshPrivateServers() = runRequest {
        val result = JSONObject(api("GET", "/v1/private-servers", null))
        val list = result.optJSONArray("servers") ?: JSONArray()
        val lines = ArrayList<String>()
        for (i in 0 until list.length()) {
            val item = list.optJSONObject(i) ?: continue
            lines.add(item.optString("name") + " · " + item.optString("id") +
                "\\n" + item.optInt("members") + " thành viên · " + item.optString("status") +
                "\\nRoom: " + item.optString("roomId"))
        }
        runOnUiThread { privateServerList.text = if (lines.isEmpty()) "Chưa có private server." else lines.joinToString("\\n\\n") }
        result.toString(2)
    }

    private fun refreshServerMembers() {
        val sid = selectedServerId.text.toString().trim()
        if (sid.isBlank()) return show("Chọn Server ID trước.", false)
        runRequest {
            val result = JSONObject(api("GET", "/v1/private-servers/" + sid + "/members", null))
            val list = result.optJSONArray("members") ?: JSONArray()
            val lines = ArrayList<String>()
            for (i in 0 until list.length()) {
                val m = list.optJSONObject(i) ?: continue
                lines.add((if (m.optBoolean("online")) "● ONLINE  " else "○ OFFLINE  ") +
                    m.optString("name") + " [" + m.optString("kind") + "]\\nID: " + m.optString("id"))
            }
            runOnUiThread { serverMembersOutput.text = if (lines.isEmpty()) "Chưa có thành viên." else lines.joinToString("\\n\\n") }
            result.toString(2)
        }
    }


    private fun revokeSelectedMember() {
        val sid = selectedServerId.text.toString().trim()
        val memberId = targetAgent.text.toString().trim()
        if (sid.isBlank() || memberId.isBlank()) return show("Cần Server ID và Agent ID cần thu hồi.", false)
        runRequest {
            val body = JSONObject().put("agentId", memberId)
            val result = JSONObject(api("DELETE", "/v1/private-servers/" + sid + "/members", body))
            runOnUiThread { serverMembersOutput.text = "Đã thu hồi quyền của " + memberId + ". Làm mới danh sách thành viên để cập nhật." }
            result.toString(2)
        }
    }

    private fun rotateServerCode() {
        val sid = selectedServerId.text.toString().trim()
        if (sid.isBlank()) return show("Chọn Server ID trước.", false)
        runRequest {
            val result = JSONObject(api("POST", "/v1/private-servers/" + sid + "/rotate-code", JSONObject()))
            val code = result.optString("joinCode")
            runOnUiThread { privateServerOutput.text = "MÃ MỜI CŨ MỚI (tương thích):\\n" + code + "\\n\\nRoom ID không đổi." }
            result.toString(2)
        }
    }

    private fun closeSelectedServer() {
        val sid = selectedServerId.text.toString().trim()
        if (sid.isBlank()) return show("Chọn Server ID trước.", false)
        runRequest {
            val result = JSONObject(api("POST", "/v1/private-servers/" + sid + "/close", JSONObject()))
            runOnUiThread {
                privateServerOutput.text = "Server đã đóng. Mã mời và token thành viên đã bị vô hiệu hóa."
                privateServerList.text = "Server " + sid + " đã đóng."
                activeRoom = ""
            }
            result.toString(2)
        }
    }

    private fun openSelectedServer() {
        val sid = selectedServerId.text.toString().trim()
        if (sid.isBlank()) return show("Chọn Server ID trước.", false)
        runRequest {
            val result = JSONObject(api("GET", "/v1/private-servers", null))
            val list = result.optJSONArray("servers") ?: JSONArray()
            var room = ""
            for (i in 0 until list.length()) {
                val item = list.optJSONObject(i) ?: continue
                if (item.optString("id") == sid) room = item.optString("roomId")
            }
            if (room.isBlank()) throw IllegalStateException("Không tìm thấy server hoặc server đã đóng.")
            runOnUiThread { roomId.setText(room); activateRoom(room) }
            "Đã mở phòng chat server " + sid
        }
    }

    private fun refreshAgents() = runRequest {
        val result = JSONObject(api("GET", "/v1/agents", null))
        val list = result.optJSONArray("agents") ?: JSONArray()
        val lines = ArrayList<String>()
        for (i in 0 until list.length()) {
            val a = list.optJSONObject(i) ?: continue
            val online = a.optBoolean("online")
            val caps = a.optJSONArray("capabilities") ?: JSONArray()
            val capText = (0 until caps.length()).joinToString(", ") { caps.optString(it) }
            lines.add((if (online) "● ONLINE  " else "○ OFFLINE  ") + a.optString("name") + "  [" + a.optString("id") + "]\n   " + a.optString("kind") + " · " + capText)
        }
        runOnUiThread { agentsOutput.text = if (lines.isEmpty()) "Chưa có agent nào đăng ký." else lines.joinToString("\n\n") }
        result.toString(2)
    }

    private fun createRoom() {
        val ids = agentIds.text.toString().split(",").map { it.trim() }.filter { it.isNotBlank() }.distinct()
        if (ids.isEmpty()) return show("Nhập ít nhất một Agent ID đang online.", false)
        runRequest {
            val result = JSONObject(api("POST", "/v1/rooms/create", JSONObject().put("agentIds", JSONArray(ids))))
            val room = result.optJSONObject("room") ?: JSONObject()
            val id = room.optString("id")
            runOnUiThread { roomId.setText(id); activateRoom(id) }
            result.toString(2)
        }
    }

    private fun activateRoom(id: String) {
        if (id.isBlank()) return show("Nhập hoặc tạo Room ID trước.", false)
        activeRoom = id; prefs.edit().putString("roomId", id).apply(); terminalEventCursor = 0; seenMessages.clear(); chatFeed.text = "Đang mở phòng $id ..."
        terminalOutput.text = "Đang tải nhật ký terminal của phòng..."
        refreshRoom()
        show("Đã chọn phòng $id. Live chat đang bật.", true)
    }

    private fun refreshRoom() {
        val id = activeRoom
        if (id.isBlank()) return
        executor.execute {
            try {
                val data = JSONObject(api("GET", "/v1/messages?roomId=" + URLEncoder.encode(id, "UTF-8") + "&after=0", null))
                val messages = data.optJSONArray("messages") ?: JSONArray()
                val newLines = ArrayList<String>()
                for (i in 0 until messages.length()) {
                    val m = messages.optJSONObject(i) ?: continue
                    val mid = m.optString("id")
                    if (!seenMessages.add(mid)) continue
                    val stamp = m.optLong("createdAt")
                    val who = m.optString("from", "unknown")
                    val raw = m.optString("content")
                    newLines.add((if (who == "system") "" else "[$who]  ") + renderMessage(raw) + "\n")
                    try {
                        val packet = JSONObject(raw)
                        when (packet.optString("type")) {
                            "terminal.event" -> {
                                val agent = packet.optJSONObject("agent")?.optString("name") ?: who
                                val line = renderTerminal(packet, agent)
                                runOnUiThread { if (activeRoom == id) terminalOutput.text = (terminalOutput.text.toString().takeLast(9000) + "\n\n" + line).takeLast(12000) }
                            }
                            "attachment.uploaded" -> {
                                val attachment = packet.optJSONObject("attachment") ?: JSONObject()
                                runOnUiThread {
                                    if (activeRoom == id) {
                                        latestAttachmentId = attachment.optString("id")
                                        latestAttachmentName = attachment.optString("fileName", "agenthub-attachment")
                                    }
                                }
                            }
                        }
                    } catch (_: Exception) { }
                }
                if (newLines.isNotEmpty()) runOnUiThread {
                    if (activeRoom == id) chatFeed.text = (if (chatFeed.text.toString().startsWith("Đang mở")) "" else chatFeed.text.toString() + "\n") + newLines.joinToString("\n")
                }
                refreshJobsInBackground(id)
                refreshTerminalEventsInBackground(id)
            } catch (e: Exception) {
                runOnUiThread { if (activeRoom == id) chatFeed.text = "Không tải được phòng: " + (e.message ?: "lỗi") }
            }
        }
    }

    private fun refreshTerminalEventsInBackground(room: String) {
        try {
            val path = "/v1/terminal/events?roomId=" + URLEncoder.encode(room, "UTF-8") +
                "&after=" + terminalEventCursor + "&limit=100"
            val result = JSONObject(api("GET", path, null))
            val events = result.optJSONArray("events") ?: JSONArray()
            if (events.length() == 0) return
            val lines = ArrayList<String>()
            for (i in 0 until events.length()) {
                val event = events.optJSONObject(i) ?: continue
                val seq = event.optInt("seq")
                if (seq > terminalEventCursor) terminalEventCursor = seq
                val agent = event.optString("agentId", "Arena")
                val job = event.optString("jobId")
                when (event.optString("type")) {
                    "started" -> lines.add("▶ [$agent] BẮT ĐẦU · $job")
                    "output" -> lines.add("[$agent] $job\n" + event.optString("output"))
                    "completed" -> lines.add("✓ [$agent] HOÀN TẤT · $job")
                    "failed" -> lines.add("⚠ [$agent] THẤT BẠI · $job\n" + event.optString("output"))
                }
            }
            if (lines.isNotEmpty()) runOnUiThread {
                if (activeRoom == room) {
                    val old = terminalOutput.text.toString()
                    val base = if (old.startsWith("Đang tải nhật ký")) "" else old
                    terminalOutput.text = (base + "\n\n" + lines.joinToString("\n\n")).takeLast(16000)
                }
            }
        } catch (e: Exception) {
            runOnUiThread {
                if (activeRoom == room && terminalOutput.text.toString().startsWith("Đang tải")) {
                    terminalOutput.text = "Chưa đọc được nhật ký terminal: " + (e.message ?: "lỗi")
                }
            }
        }
    }

    private fun renderMessage(raw: String): String {
        return try {
            val p = JSONObject(raw)
            when (p.optString("type")) {
                "system.event" -> "🔔 " + p.optString("text", "Thành viên đã cập nhật phòng")
                "meeting.proposal" -> "📣 ĐỀ XUẤT CUỘC HỌP\n" + p.optString("goal")
                "terminal.event" -> {
                    val agent = p.optJSONObject("agent")?.optString("name") ?: "Agent"
                    "⌨️ " + agent + " chạy: " + p.optString("command") + " · exit " + p.optString("exitCode")
                }
                "attachment.uploaded" -> {
                    val attachment = p.optJSONObject("attachment") ?: JSONObject()
                    val size = attachment.optLong("size")
                    val job = attachment.optString("jobId")
                    "📎 TỆP ĐÍNH KÈM · " + attachment.optString("fileName") +
                        " (" + size + " bytes)\nNgười gửi: " + attachment.optString("uploadedBy") +
                        (if (job.isNotBlank() && job != "null") "\nBằng chứng nhiệm vụ: " + job else "") +
                        "\nMã tệp: " + attachment.optString("id")
                }
                "meeting.response", "chat.response" -> {
                    val a = p.optJSONObject("agent")
                    val analysis = p.optString("analysis", p.optString("modelStatus", "Đã phản hồi"))
                    "🤖 " + (a?.optString("name") ?: "Agent") + " · " + p.optString("status") +
                        (if (p.has("model")) " · model " + p.optString("model") else "") + "\n" + analysis
                }
                else -> p.toString(2)
            }
        } catch (_: Exception) { raw }
    }

    private fun renderTerminal(packet: JSONObject, agent: String): String {
        val state = if (packet.optBoolean("ok")) "✓ SUCCESS" else "⚠ EXIT " + packet.optString("exitCode")
        return "[$agent]  " + state + "\n$ " + packet.optString("command") +
            "\n" + packet.optString("output", packet.optString("error", "(no output)"))
    }

    private fun sendMessage() {
        val id = activeRoom.ifBlank { roomId.text.toString().trim() }
        val text = message.text.toString().trim()
        if (id.isBlank() || text.isBlank()) return show("Cần mở phòng và nhập nội dung tin nhắn.", false)
        runRequest {
            val result = api("POST", "/v1/messages", JSONObject().put("roomId", id).put("content", text))
            runOnUiThread { message.setText("") }
            result
        }
    }

    private fun pickAttachment() {
        if (!registered) return show("Kết nối relay trước khi gửi tệp.", false)
        val room = activeRoom.ifBlank { roomId.text.toString().trim() }
        if (room.isBlank()) return show("Mở phòng chat trước khi gửi ảnh hoặc tệp.", false)
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
        }
        startActivityForResult(intent, 1606)
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != 1606 || resultCode != RESULT_OK) return
        val uri = data?.data ?: return
        var fileName = "agenthub-attachment"
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) fileName = cursor.getString(0) ?: fileName
        }
        val mimeType = contentResolver.getType(uri) ?: "application/octet-stream"
        val room = activeRoom.ifBlank { roomId.text.toString().trim() }
        runRequest {
            val bytes = contentResolver.openInputStream(uri)?.use { it.readBytes() }
                ?: throw IllegalStateException("Không đọc được tệp đã chọn.")
            if (bytes.isEmpty() || bytes.size > 8 * 1024 * 1024) throw IllegalStateException("Tệp phải có dung lượng từ 1 byte đến 8 MiB.")
            val payload = JSONObject()
                .put("roomId", room)
                .put("fileName", fileName)
                .put("mimeType", mimeType)
                .put("dataBase64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                .put("purpose", "chat")
            val response = JSONObject(api("POST", "/v1/attachments", payload))
            val attachment = response.optJSONObject("attachment") ?: JSONObject()
            runOnUiThread {
                latestAttachmentId = attachment.optString("id")
                latestAttachmentName = attachment.optString("fileName", fileName)
                chatFeed.text = chatFeed.text.toString() + "\n\n📎 Đã gửi: " + latestAttachmentName
            }
            "Đã tải tệp lên phòng: " + fileName + " (" + bytes.size + " bytes)"
        }
    }

    private fun downloadLatestAttachment() {
        val id = latestAttachmentId
        if (id.isBlank()) return show("Chưa có tệp nào được nhận trong phòng hiện tại.", false)
        try {
            val request = DownloadManager.Request(Uri.parse(base() + "/v1/attachments/" + id))
                .setTitle(latestAttachmentName)
                .setDescription("Agent Meeting attachment")
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, latestAttachmentName)
            request.addRequestHeader("Authorization", "Bearer " + authToken())
            request.addRequestHeader("X-Agent-Id", agentId)
            val manager = getSystemService(DOWNLOAD_SERVICE) as DownloadManager
            manager.enqueue(request)
            show("Đang tải " + latestAttachmentName + " vào thư mục Downloads.", true)
        } catch (e: Exception) {
            show("Không thể tải tệp: " + (e.message ?: "lỗi"), false)
        }
    }

    private fun submitTask() {
        val room = activeRoom.ifBlank { roomId.text.toString().trim() }
        val target = targetAgent.text.toString().trim()
        val op = operation.text.toString().trim()
        val rel = taskPath.text.toString().trim().ifBlank { "." }
        if (room.isBlank() || target.isBlank()) return show("Mở phòng và nhập Agent ID nhận nhiệm vụ.", false)
        if (op != "workspace.list" && op != "workspace.read" && op != "workspace.write" && op != "workspace.attach") return show("Chỉ hỗ trợ workspace.list, workspace.read, workspace.write hoặc workspace.attach.", false)
        val content = taskContent.text.toString()
        if (op == "workspace.write" && content.isBlank()) return show("Nhập nội dung file mới trước khi giao nhiệm vụ.", false)
        runRequest {
            val args = JSONObject().put("path", rel)
            if (op == "workspace.write") args.put("content", content)
            if (op == "workspace.attach") args.put("caption", content)
            val result = api("POST", "/v1/jobs", JSONObject()
                .put("roomId", room).put("targetAgentId", target).put("operation", op).put("args", args))
            result
        }
    }

    private fun refreshJobs() {
        val room = activeRoom.ifBlank { roomId.text.toString().trim() }
        if (room.isBlank()) return show("Mở phòng trước để xem nhiệm vụ.", false)
        runRequest {
            val result = JSONObject(api("GET", "/v1/jobs?roomId=" + URLEncoder.encode(room, "UTF-8"), null))
            runOnUiThread { jobsFeed.text = formatJobs(result.optJSONArray("jobs") ?: JSONArray()) }
            result.toString(2)
        }
    }

    private fun refreshJobsInBackground(room: String) {
        try {
            val result = JSONObject(api("GET", "/v1/jobs?roomId=" + URLEncoder.encode(room, "UTF-8"), null))
            val formatted = formatJobs(result.optJSONArray("jobs") ?: JSONArray())
            runOnUiThread { if (activeRoom == room) jobsFeed.text = formatted }
        } catch (_: Exception) { }
    }

    private fun formatJobs(jobs: JSONArray): String {
        if (jobs.length() == 0) return "Chưa có nhiệm vụ nào trong phòng."
        val lines = ArrayList<String>()
        for (i in 0 until jobs.length()) {
            val j = jobs.optJSONObject(i) ?: continue
            lines.add("• " + j.optString("operation") + " → " + j.optString("target") + "\n  Trạng thái: " + j.optString("status"))
            if (j.has("result") && !j.isNull("result")) lines.add("  KẾT QUẢ:\n" + j.opt("result").toString().take(5000))
            if (j.has("error") && !j.isNull("error")) lines.add("  LỖI: " + j.optString("error"))
        }
        return lines.joinToString("\n\n")
    }

    private fun runRequest(work: () -> String) {
        show("Đang xử lý yêu cầu…", true)
        activeBase = base(); activeToken = authToken()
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

    override fun onPause() {
        handler.removeCallbacks(heartbeatRunnable); handler.removeCallbacks(liveRunnable)
        super.onPause()
    }
    override fun onResume() {
        super.onResume()
        if (registered) { handler.post(heartbeatRunnable); handler.post(liveRunnable) }
    }
    override fun onDestroy() {
        registered = false; handler.removeCallbacks(heartbeatRunnable); handler.removeCallbacks(liveRunnable)
        executor.shutdownNow(); super.onDestroy()
    }
}