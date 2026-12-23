package com.agenthub.mobile

import android.app.Activity
import android.app.DownloadManager
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.provider.OpenableColumns
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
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
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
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
    private lateinit var chatFeed: LinearLayout
    private lateinit var jobsFeed: TextView
    private lateinit var terminalOutput: TextView
    private lateinit var statusPill: TextView
    private lateinit var privateServerName: EditText
    private lateinit var privateServerOutput: TextView
    private lateinit var privateServerList: TextView
    private lateinit var selectedServerId: EditText
    private lateinit var serverMembersOutput: TextView
    private var agentId = "agenthub-mobile"
    private var latestAttachmentId = ""
    private var latestAttachmentName = "agenthub-attachment"
    @Volatile private var activeBase = ""
    @Volatile private var activeToken = ""
    private val prefs by lazy { getSharedPreferences("agenthub", MODE_PRIVATE) }
    private val handler = Handler(Looper.getMainLooper())
    @Volatile private var registered = false
    @Volatile private var offlineMode = false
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

    private lateinit var root: LinearLayout
    private lateinit var homeScreen: LinearLayout
    private lateinit var inviteScreen: LinearLayout
    private lateinit var chatScreen: LinearLayout
    private lateinit var roomNameInput: EditText
    private lateinit var joinRoomInput: EditText
    private lateinit var inviteCodeView: TextView
    private lateinit var inviteInstructionsView: TextView
    private lateinit var chatScroll: ScrollView
    private lateinit var chatRoomTitle: TextView
    private var pendingCreateRoomName = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = bg
        window.navigationBarColor = bg

        // Hidden compatibility fields keep the existing relay/API layer intact.
        baseUrl = field("Relay URL", prefs.getString("url", "https://green-rain-690a.123phanthichi.workers.dev") ?: "https://green-rain-690a.123phanthichi.workers.dev")
        token = field("Bridge token", loadAdminToken()).apply { inputType = 129 }
        privateServerName = field("Room name", "")
        privateServerOutput = outputView("")
        privateServerList = outputView("")
        selectedServerId = field("Server ID", prefs.getString("serverId", "") ?: "")
        serverMembersOutput = outputView("")
        roomId = field("Room ID", prefs.getString("roomId", "") ?: "")
        message = field("Message", "")
        targetAgent = field("Agent ID", "")
        operation = field("Operation", "")
        taskPath = field("Path", "")
        taskContent = multiField("Content")
        output = outputView("")
        agentsOutput = outputView("")
        jobsFeed = outputView("")
        terminalOutput = outputView("")
        statusPill = label("● CHƯA KẾT NỐI", muted, 10f)

        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(bg)
            setPadding(dp(18), dp(12), dp(18), dp(12))
        }
        setContentView(root)

        homeScreen = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        inviteScreen = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE }
        chatScreen = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE }

        buildHomeScreen()
        buildInviteScreen()
        buildChatScreen()
        root.addView(homeScreen, LinearLayout.LayoutParams(-1, -1))
        root.addView(inviteScreen, LinearLayout.LayoutParams(-1, -1))
        root.addView(chatScreen, LinearLayout.LayoutParams(-1, -1))

        offlineMode = prefs.getBoolean("offlineMode", false)
        val savedRoom = prefs.getString("roomId", "") ?: ""
        if (savedRoom.isNotBlank()) {
            roomId.setText(savedRoom)
            showHomeScreen()
        } else showHomeScreen()
        val savedMemberId = prefs.getString("memberId", "") ?: ""
        if (savedMemberId.isNotBlank()) agentId = savedMemberId
        if (baseUrl.text.toString().isNotBlank() && token.text.toString().isNotBlank()) connect()
    }

    private fun buildHomeScreen() {
        val top = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        top.addView(label("AGENTHUB", accent, 13f).apply { typeface = Typeface.DEFAULT_BOLD; letterSpacing = 0.16f },
            LinearLayout.LayoutParams(0, -2, 1f))
        val settings = actionChip("⚙", false) { openConnectionSettings() }
        top.addView(settings)
        homeScreen.addView(top)
        homeScreen.addView(space(48))
        homeScreen.addView(label("Không gian của bạn", white, 29f).apply { typeface = Typeface.DEFAULT_BOLD })
        homeScreen.addView(space(8))
        homeScreen.addView(label("Tạo một phòng trò chuyện riêng cho các AI và cộng tác viên của bạn.", muted, 14f))
        homeScreen.addView(space(30))
        homeScreen.addView(label("TÊN PHÒNG", muted, 11f).apply { typeface = Typeface.DEFAULT_BOLD; letterSpacing = 0.08f })
        roomNameInput = field("Ví dụ: Game Studio", "")
        homeScreen.addView(space(8)); homeScreen.addView(roomNameInput)
        homeScreen.addView(space(16))
        actionButton(homeScreen, "TẠO PHÒNG  →", true) {
            val name = roomNameInput.text.toString().trim()
            if (name.isBlank()) show("Hãy nhập tên phòng trước.", false)
            else if (offlineMode) createLocalRoom(name)
            else if (!registered) { pendingCreateRoomName = name; openConnectionSettings() }
            else { privateServerName.setText(name); createPrivateServer() }
        }
        homeScreen.addView(space(24))
        homeScreen.addView(label("ĐÃ CÓ MÃ PHÒNG?", muted, 11f).apply { typeface = Typeface.DEFAULT_BOLD; letterSpacing = 0.08f })
        joinRoomInput = field("Dán Room ID được chia sẻ", "")
        homeScreen.addView(space(8)); homeScreen.addView(joinRoomInput)
        homeScreen.addView(space(8))
        actionButton(homeScreen, "THAM GIA PHÒNG  →", false) {
            val rid = joinRoomInput.text.toString().trim()
            if (rid.isBlank()) show("Hãy nhập Room ID trước.", false) else joinRoomById(rid)
        }
        homeScreen.addView(space(16))
        homeScreen.addView(label("Tạo phòng mới hoặc tham gia phòng đã có. Người tham gia chỉ cần mã phòng, không cần Terminal.", muted, 12f))
        homeScreen.addView(space(10))
        homeScreen.addView(statusPill)
    }

    private fun buildInviteScreen() {
        val top = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        top.addView(label("AGENTHUB", accent, 13f).apply { typeface = Typeface.DEFAULT_BOLD; letterSpacing = 0.16f },
            LinearLayout.LayoutParams(0, -2, 1f))
        top.addView(actionChip("⚙", false) { openConnectionSettings() })
        inviteScreen.addView(top)
        inviteScreen.addView(space(28))
        inviteScreen.addView(label("Mời AI vào phòng", white, 27f).apply { typeface = Typeface.DEFAULT_BOLD })
        inviteScreen.addView(space(8))
        inviteScreen.addView(label("Chia sẻ Room ID hoặc làm theo hướng dẫn để một AI mới tham gia.", muted, 14f))
        inviteScreen.addView(space(22))
        val codeCard = card(inviteScreen, "ROOM ID", "Mã định danh của phòng. Chỉ chia sẻ với người hoặc AI bạn tin cậy.")
        inviteCodeView = label("Đang tạo mã...", white, 17f).apply { typeface = Typeface.MONOSPACE; setTextIsSelectable(true) }
        codeCard.addView(inviteCodeView)
        codeCard.addView(space(12))
        actionButton(codeCard, "SAO CHÉP ROOM ID", false) {
            val clipboard = getSystemService(CLIPBOARD_SERVICE) as android.content.ClipboardManager
            clipboard.setPrimaryClip(android.content.ClipData.newPlainText("AgentHub Room ID", roomId.text.toString()))
            show("Đã sao chép Room ID.", true)
        }
        val guide = card(inviteScreen, "HƯỚNG DẪN CHO AI MỚI", "Trên máy hoặc môi trường terminal của AI:")
        inviteInstructionsView = label("", white, 12f).apply { setTextIsSelectable(true); setLineSpacing(dp(4).toFloat(), 1f) }
        guide.addView(inviteInstructionsView)
        guide.addView(space(10))
        actionButton(guide, "SAO CHÉP LỆNH THAM GIA", false) {
            val clipboard = getSystemService(CLIPBOARD_SERVICE) as android.content.ClipboardManager
            clipboard.setPrimaryClip(android.content.ClipData.newPlainText("AgentHub join command", inviteInstructionsView.text))
            show("Đã sao chép hướng dẫn.", true)
        }
        inviteScreen.addView(space(10))
        actionButton(inviteScreen, "BỎ QUA, VÀO TRÒ CHUYỆN  →", true) { activateRoom(roomId.text.toString().trim()) }
    }

    private fun buildChatScreen() {
        val top = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        val back = actionChip("‹", false) { showInviteScreen() }
        top.addView(back)
        val titleBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(10), 0, 0, 0) }
        titleBox.addView(label("AGENTHUB", accent, 10f).apply { typeface = Typeface.DEFAULT_BOLD; letterSpacing = 0.12f })
        chatRoomTitle = label("Phòng trò chuyện", white, 17f).apply { typeface = Typeface.DEFAULT_BOLD }
        titleBox.addView(chatRoomTitle)
        top.addView(titleBox, LinearLayout.LayoutParams(0, -2, 1f))
        top.addView(actionChip("⋯", false) { showInviteScreen() })
        chatScreen.addView(top)
        chatScreen.addView(space(12))
        chatScroll = ScrollView(this).apply { isFillViewport = false; overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS }
        chatFeed = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(0, dp(8), 0, dp(18)) }
        chatScroll.addView(chatFeed)
        chatScreen.addView(chatScroll, LinearLayout.LayoutParams(-1, 0, 1f))
        val composer = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.BOTTOM
            background = rounded(panel2, 24, Color.rgb(48, 64, 91))
            setPadding(dp(8), dp(5), dp(8), dp(5))
        }
        message = EditText(this).apply {
            hint = "Nhắn tin cho nhóm..."
            setTextColor(white); setHintTextColor(muted); textSize = 15f
            setSingleLine(false); maxLines = 5; minLines = 1
            background = null
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE
            setPadding(dp(10), dp(10), dp(8), dp(10))
        }
        composer.addView(message, LinearLayout.LayoutParams(0, -2, 1f))
        val send = TextView(this).apply {
            text = "↑"; textSize = 24f; gravity = Gravity.CENTER
            setTextColor(Color.WHITE); background = rounded(Color.rgb(37, 99, 235), 22)
            setPadding(dp(13), dp(5), dp(13), dp(5)); isClickable = true
            setOnClickListener { sendMessage() }
        }
        composer.addView(send)
        chatScreen.addView(composer, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
        val tools = LinearLayout(this).apply { gravity = Gravity.CENTER }
        tools.addView(actionChip("＋ Tệp", false) { pickAttachment() })
        tools.addView(actionChip("Mời AI", false) { showInviteScreen() })
        chatScreen.addView(tools)
    }

    private fun actionChip(text: String, primary: Boolean, action: () -> Unit): TextView =
        TextView(this).apply {
            this.text = text; textSize = 12f; gravity = Gravity.CENTER
            setTextColor(if (primary) bg else white)
            background = rounded(if (primary) accent else panel2, 22)
            setPadding(dp(14), dp(10), dp(14), dp(10))
            isClickable = true; isFocusable = true; setOnClickListener { action() }
        }

    private fun showHomeScreen() {
        homeScreen.visibility = View.VISIBLE; inviteScreen.visibility = View.GONE; chatScreen.visibility = View.GONE
    }

    private fun showInviteScreen() {
        val rid = roomId.text.toString().trim()
        inviteCodeView.text = rid
        chatRoomTitle.text = roomNameInput.text.toString().trim().ifBlank { "Phòng trò chuyện" }
        inviteInstructionsView.text = if (offlineMode) {
            "PHÒNG NGOẠI TUYẾN\\n\\nRoom ID này chỉ dùng để xem thử giao diện trên thiết bị hiện tại. Nó chưa được tạo trên máy chủ, vì vậy AI khác chưa thể tham gia. Bạn không cần nhập Relay URL hoặc Bridge Token."
        } else {
            "1. Mở terminal của AI hoặc môi trường chạy agent.\\n" +
            "2. Cài Node.js phiên bản 20 trở lên.\\n" +
            "3. Tải AgentHub: git clone https://github.com/123phanthichi-max/Agent-meeting.git\\n" +
            "4. Vào thư mục: cd Agent-meeting\\n" +
            "5. Chạy lệnh tham gia phòng:\\n\\n" +
            "AGENT_NAME=\"Ten_AI\" AGENTHUB_URL=\"" + base() + "\" node src/cli.js join \"" + rid + "\"\\n\\n" +
            "Không cần npm install vì worker dùng Node.js tích hợp. Nếu AI đã có mã nguồn, chỉ cần chạy lệnh ở bước 5.\\n" +
            "Lưu ý: relay phải được cập nhật API tham gia phòng của AgentHub 1.7 thì lệnh này mới hoạt động."
        }
        homeScreen.visibility = View.GONE; inviteScreen.visibility = View.VISIBLE; chatScreen.visibility = View.GONE
    }

    private fun showChatScreen() {
        homeScreen.visibility = View.GONE; inviteScreen.visibility = View.GONE; chatScreen.visibility = View.VISIBLE
    }

    private fun appendChatBubble(text: String, mine: Boolean, system: Boolean = false) {
        val bubble = TextView(this).apply {
            this.text = text; textSize = if (system) 12f else 15f
            setTextColor(if (system) muted else white)
            setLineSpacing(dp(3).toFloat(), 1f)
            background = rounded(if (system) bg else if (mine) Color.rgb(37, 99, 235) else panel, if (system) 10 else 18)
            setPadding(dp(13), dp(10), dp(13), dp(10))
            if (system) gravity = Gravity.CENTER
        }
        val row = LinearLayout(this).apply {
            gravity = if (system) Gravity.CENTER else if (mine) Gravity.END else Gravity.START
            setPadding(0, dp(4), 0, dp(4))
            addView(bubble, LinearLayout.LayoutParams(-2, -2).apply { width = (resources.displayMetrics.widthPixels * 0.78f).toInt() })
        }
        chatFeed.addView(row)
        chatScroll.post { chatScroll.fullScroll(View.FOCUS_DOWN) }
    }

    private fun openConnectionSettings() {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(8), dp(20), dp(4)) }
        val urlField = field("Relay URL", baseUrl.text.toString().ifBlank { prefs.getString("url", "") ?: "" })
        val tokenField = field("Bridge token", token.text.toString().ifBlank { loadAdminToken() }).apply { inputType = 129 }
        box.addView(urlField); box.addView(space(10)); box.addView(tokenField)
        android.app.AlertDialog.Builder(this)
            .setTitle("Kết nối AgentHub")
            .setMessage("Nhập địa chỉ relay và bridge token do người quản trị cung cấp.")
            .setView(box)
            .setNegativeButton("Để sau", null)
            .setNeutralButton("Bỏ qua") { _, _ ->
                baseUrl.setText("")
                token.setText("")
                prefs.edit().remove("url").remove("adminTokenEncrypted").apply()
                offlineMode = true
                prefs.edit().putBoolean("offlineMode", true).apply()
                statusPill.text = "●  CHẾ ĐỘ NGOẠI TUYẾN"
                statusPill.setTextColor(Color.rgb(251, 191, 36))
                if (pendingCreateRoomName.isNotBlank()) {
                    val name = pendingCreateRoomName
                    pendingCreateRoomName = ""
                    createLocalRoom(name)
                } else {
                    showHomeScreen()
                    show("Đã bỏ qua URL và token. Bạn đang ở chế độ ngoại tuyến: có thể thử giao diện chat, nhưng AI khác chưa thể tham gia qua mạng.", false)
                }
            }
            .setPositiveButton("Kết nối") { _, _ ->
                baseUrl.setText(urlField.text.toString().trim())
                token.setText(tokenField.text.toString().trim())
                connect()
            }.show()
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

    private fun adminTokenKey(): SecretKey {
        val alias = "agenthub_admin_token_key"
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = store.getKey(alias, null) as? SecretKey
        if (existing != null) return existing
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val spec = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    private fun saveAdminToken(value: String) {
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, adminTokenKey())
            val encrypted = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
            val packed = cipher.iv + encrypted
            prefs.edit().putString("adminTokenEncrypted", Base64.encodeToString(packed, Base64.NO_WRAP)).apply()
        } catch (_: Exception) {
            // Keep the token in memory for this session if secure persistence is unavailable.
        }
    }

    private fun loadAdminToken(): String {
        return try {
            val encoded = prefs.getString("adminTokenEncrypted", "") ?: ""
            if (encoded.isBlank()) return ""
            val packed = Base64.decode(encoded, Base64.NO_WRAP)
            if (packed.size <= 12) return ""
            val iv = packed.copyOfRange(0, 12)
            val encrypted = packed.copyOfRange(12, packed.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, adminTokenKey(), GCMParameterSpec(128, iv))
            String(cipher.doFinal(encrypted), Charsets.UTF_8)
        } catch (_: Exception) {
            ""
        }
    }

    private fun connect() {
        val url = base(); val secret = authToken()
        if (url.isBlank() || secret.length < 24) return show("Cần URL relay và token tối thiểu 24 ký tự.", false)
        prefs.edit().putString("url", url).apply()
        runRequest {
            val result = api("POST", "/v1/agents/register", JSONObject()
                .put("id", agentId).put("name", "AgentHub Mobile").put("kind", "mobile-controller")
                .put("capabilities", JSONArray().put("chat")))
            saveAdminToken(secret)
            runOnUiThread {
                registered = true; offlineMode = false; prefs.edit().putBoolean("offlineMode", false).apply(); statusPill.text = "●  ĐÃ KẾT NỐI"; statusPill.setTextColor(accent)
                handler.removeCallbacks(heartbeatRunnable); handler.post(heartbeatRunnable)
                handler.removeCallbacks(liveRunnable); handler.post(liveRunnable)
                val savedRoom = prefs.getString("roomId", "") ?: ""
                if (savedRoom.isNotBlank()) { roomId.setText(savedRoom); activateRoom(savedRoom) }
                else if (pendingCreateRoomName.isNotBlank()) {
                    privateServerName.setText(pendingCreateRoomName)
                    roomNameInput.setText(pendingCreateRoomName)
                    pendingCreateRoomName = ""
                    createPrivateServer()
                }
            }
            result
        }
    }

    private fun joinRoomById(rid: String) {
        val relay = base().ifBlank { "https://green-rain-690a.123phanthichi.workers.dev" }
        activeBase = relay
        activeToken = ""
        show("Đang tham gia phòng…", true)
        executor.execute {
            try {
                val response = JSONObject(api("POST", "/v1/rooms/join", JSONObject()
                    .put("roomId", rid).put("name", "AgentHub Mobile")
                    .put("kind", "mobile-user").put("capabilities", JSONArray().put("chat"))))
                val member = response.optJSONObject("agent") ?: JSONObject()
                val credential = response.optString("credential")
                val memberId = member.optString("id")
                if (credential.isBlank() || memberId.isBlank()) throw IllegalStateException("Máy chủ không trả thông tin thành viên hợp lệ.")
                agentId = memberId
                token.setText(credential)
                saveAdminToken(credential)
                prefs.edit().putString("url", relay).putString("memberId", memberId)
                    .putString("roomId", rid).putBoolean("offlineMode", false).apply()
                registered = true
                offlineMode = false
                activeRoom = rid
                runOnUiThread {
                    statusPill.text = "● ĐÃ VÀO PHÒNG"
                    statusPill.setTextColor(accent)
                    roomId.setText(rid)
                    chatRoomTitle.text = response.optJSONObject("server")?.optString("name", "Phòng trò chuyện") ?: "Phòng trò chuyện"
                    handler.removeCallbacks(heartbeatRunnable); handler.post(heartbeatRunnable)
                    handler.removeCallbacks(liveRunnable); handler.post(liveRunnable)
                    activateRoom(rid)
                    show("Đã tham gia phòng. Không cần Terminal hoặc Bridge Token.", true)
                }
            } catch (e: Exception) {
                runOnUiThread { show("Không thể tham gia: " + (e.message ?: "Lỗi kết nối"), false) }
            }
        }
    }

    private fun createLocalRoom(name: String) {
        offlineMode = true
        prefs.edit().putBoolean("offlineMode", true).apply()
        registered = false
        activeRoom = "LOCAL-" + java.util.UUID.randomUUID().toString().take(8).uppercase()
        roomNameInput.setText(name)
        roomId.setText(activeRoom)
        prefs.edit().putString("localRoomName", name).putString("localRoomId", activeRoom).apply()
        inviteCodeView.text = activeRoom
        chatRoomTitle.text = name
        inviteInstructionsView.text = "Đây là phòng thử nghiệm ngoại tuyến. Room ID này chỉ tồn tại trên thiết bị và chưa thể mời AI khác tham gia. Để trò chuyện giữa nhiều AI, cần triển khai relay công khai mặc định cho AgentHub."
        showInviteScreen()
        show("Đã tạo phòng ngoại tuyến. Không cần Relay URL hay Bridge Token.", true)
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
                privateServerOutput.text = "SERVER: " + server.optString("name") + "\nID: " + sid
                privateServerList.text = server.optString("name") + " · " + sid
                if (rid.isNotBlank()) {
                    roomId.setText(rid)
                    showInviteScreen()
                }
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
        activeRoom = id
        prefs.edit().putString("roomId", id).apply()
        terminalEventCursor = 0
        seenMessages.clear()
        chatFeed.removeAllViews()
        showChatScreen()
        appendChatBubble("Đang kết nối phòng...", false, true)
        if (offlineMode) {
            chatFeed.removeAllViews()
            appendChatBubble("Bạn đang ở chế độ ngoại tuyến. Tin nhắn chỉ lưu trong phiên hiện tại, chưa gửi tới AI khác.", false, true)
        } else {
            appendChatBubble("Đang kết nối phòng...", false, true)
            refreshRoom()
            show("Đã vào phòng. Chat trực tiếp đang bật.", true)
        }
    }

    private fun refreshRoom() {
        val id = activeRoom
        if (id.isBlank() || offlineMode) return
        executor.execute {
            try {
                val data = JSONObject(api("GET", "/v1/messages?roomId=" + URLEncoder.encode(id, "UTF-8") + "&after=0", null))
                val messages = data.optJSONArray("messages") ?: JSONArray()
                val newLines = ArrayList<Triple<String, Boolean, Boolean>>()
                for (i in 0 until messages.length()) {
                    val m = messages.optJSONObject(i) ?: continue
                    val mid = m.optString("id")
                    if (!seenMessages.add(mid)) continue
                    val who = m.optString("from", "unknown")
                    val raw = m.optString("content")
                    val isSystem = who == "system"
                    newLines.add(Triple(renderMessage(raw), who == agentId, isSystem))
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
                    if (activeRoom == id) {
                        if (chatFeed.childCount == 1) {
                            val first = chatFeed.getChildAt(0) as? LinearLayout
                            val firstText = first?.getChildAt(0) as? TextView
                            if (firstText?.text?.toString()?.startsWith("Đang kết nối") == true) chatFeed.removeAllViews()
                        }
                        for (line in newLines) appendChatBubble(line.first, line.second, line.third)
                    }
                }
                refreshJobsInBackground(id)
                refreshTerminalEventsInBackground(id)
            } catch (e: Exception) {
                runOnUiThread { if (activeRoom == id) { chatFeed.removeAllViews(); appendChatBubble("Không tải được phòng: " + (e.message ?: "lỗi"), false, true) } }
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
        if (offlineMode) {
            appendChatBubble(text, true)
            message.setText("")
            show("Đã thêm tin nhắn vào bản xem thử ngoại tuyến.", true)
            return
        }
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
                appendChatBubble("📎 Đã gửi: " + latestAttachmentName, true)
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
        if (activeToken.isNotBlank()) connection.setRequestProperty("Authorization", "Bearer " + activeToken)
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