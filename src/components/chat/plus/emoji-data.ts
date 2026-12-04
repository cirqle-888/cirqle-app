/** A compact emoji set — enough for chat, no library and nothing to download. */
export const EMOJI_GROUPS: { label: string; icon: string; emoji: string[] }[] = [
  { label: 'Smileys', icon: '😀', emoji: '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😌 😔 😪 😴 😷 🤒 🤕 🤢 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬'.split(' ') },
  { label: 'Gestures', icon: '👍', emoji: '👍 👎 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 🤝 🙏 👏 🙌 👐 🤲 💪 ✍️ 🫡 🫶 👀 🧠 🫂 🤷 🙋 🙅 🙆 💁 🤦'.split(' ') },
  { label: 'Hearts', icon: '❤️', emoji: '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💯 💢 💥 💫 💦 💨 💬 💭 🔥 ✨ ⭐ 🌟 ⚡ 🎉 🎊 🎁 🏆 🥇 🎯'.split(' ') },
  { label: 'Work', icon: '✅', emoji: '✅ ❌ ❗ ❓ ⚠️ 🚫 🔔 🔕 📌 📍 📎 🔗 📝 ✏️ 📄 📁 📂 📊 📈 📉 🗓️ ⏰ ⏳ ⌛ 💼 💻 🖥️ 📱 ☎️ 📧 📨 📤 📥 🖨️ 🎨 🖌️ 📷 🎥 🎬 🎤 🔍 🔒 🔑 💡 🛠️ ⚙️ 🧾 💰 💵 💳 🚀 🏁 🆗 🆕 🔴 🟠 🟡 🟢 🔵 🟣'.split(' ') },
  { label: 'Food & life', icon: '☕', emoji: '☕ 🍵 🥤 🍺 🍕 🍔 🍟 🌮 🍛 🍚 🍜 🍰 🎂 🍫 🍪 🍎 🍌 🍉 🥭 🌴 🌞 🌙 ☁️ 🌧️ ⛈️ 🌈 🌊 🏠 🏢 🚗 🚌 ✈️ 🛵 ⚽ 🏏 🎵 🎶 🐶 🐱 🌹 🌸 🌻'.split(' ') },
]
/** The six on a held message's reaction pill, as in WhatsApp; + opens the rest. */
export const MENU_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏']
