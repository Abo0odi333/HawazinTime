(() => {
'use strict';

const EXACT = {
  // Tabs & Sidebar
  'الرئيسية': 'Home',
  'الأجهزة': 'Devices',
  'الطلاب': 'Students',
  'الحضور والانصراف': 'Attendance',
  'النظام': 'System',
  'لوحة المعلومات': 'Dashboard',
  'سجلات البصمات': 'Punch Logs',
  'الأقسام': 'Departments',
  'الورديات ووقت التأخير': 'Shifts & Late Rules',
  'التقرير اليومي': 'Daily Report',
  'تقرير الغياب': 'Absence Report',
  'تقرير التأخير': 'Late Report',
  'التقرير الشهري': 'Monthly Report',
  'الإعدادات': 'Settings',
  'المظهر': 'Appearance',
  'بوت التيليجرام': 'Telegram Bot',
  'سجل النشاط': 'Activity Log',
  'النسخ الاحتياطي': 'Backup',
  'التحديث': 'Updates',
  'تعديل': 'Edit',
  'تم': 'Done',
  'قفل': 'Lock',
  'إضافة زر سريع:': 'Add quick shortcut:',

  // Dashboard
  'إجمالي الطلاب': 'Total Students',
  'حضروا اليوم': 'Present Today',
  'متأخرون': 'Late',
  'غائبون': 'Absent',
  'آخر البصمات': 'Recent Punches',
  'حالة الأجهزة': 'Devices Status',
  'حضور اليوم': 'Today Attendance',
  'نسبة الحضور حسب القسم': 'Attendance by Department',
  'المتأخرون اليوم': 'Late Today',
  'الغائبون اليوم': 'Absent Today',
  'الإجمالي': 'Total',
  'متصل': 'Online',
  'غير متصل': 'Offline',
  'لم يتم الاتصال': 'Not Connected',
  'في الوقت': 'On Time',
  'حضور في الوقت': 'On Time',
  'متأخر': 'Late',
  'غائب': 'Absent',
  'حاضر': 'Present',
  'تأخير': 'Late',
  'غياب': 'Absent',
  'لم يبدأ الدوام': 'Not Started',
  'لا يوجد': 'None',
  'عرض التقرير الكامل': 'View Full Report',
  'تعديل الواجهة': 'Customize Layout',
  'حفظ وإغلاق': 'Save & Close',
  'استعادة الافتراضي': 'Reset Default',
  'تراتيب جاهزة:': 'Layout Presets:',
  'افتراضي': 'Default',
  'تركيز على الإحصائيات': 'Stats Focus',
  'المتابعة السريعة': 'Live Feed',
  'مضغوط (إحصائيات فقط)': 'Compact (Stats Only)',
  'عمودي 1': 'Vertical 1',
  'عمودي 2': 'Vertical 2',
  'عناصر مخفية (اضغط لإرجاعها):': 'Hidden widgets (click to restore):',
  'حرّك أي بطاقة بحرية لأي مكان على اللوحة من شريطها العلوي، واسحب أي حد أو زاوية لتغيير عرضها وطولها بشكل مستقل.': 'Drag any card freely by its top bar, and drag any edge or corner to resize it independently.',
  'لا توجد بصمات بعد. اضغط «مزامنة الأجهزة».': 'No punches yet. Click "Sync Devices".',

  // Devices & Punches
  'أضف الجهاز بعنوان IP ثم اضغط سحب البيانات': 'Add device by IP address then click Pull Data',
  '+ إضافة جهاز': '+ Add Device',
  'مزامنة الأجهزة': 'Sync Devices',
  'جاري المزامنة...': 'Syncing...',
  'اسم الجهاز': 'Device Name',
  'الرقم التسلسلي': 'Serial Number',
  'المنطقة': 'Area',
  'عنوان IP': 'IP Address',
  'المنفذ': 'Port',
  'الحالة': 'Status',
  'آخر مزامنة': 'Last Sync',
  'البصمات': 'Punches',
  'اختبار': 'Test',
  'سحب البيانات': 'Pull Data',
  'جاري السحب...': 'Pulling...',
  'حذف': 'Delete',
  'لا توجد أجهزة': 'No devices added',
  'يتصل البرنامج بالجهاز مباشرة عبر الشبكة (المنفذ الافتراضي 4370). تأكد أن الجهاز والكمبيوتر على نفس الشبكة.': 'Connects directly over LAN (default port 4370). Make sure the device and PC are on the same network.',
  'تصدير Excel': 'Export Excel',
  'طباعة': 'Print',
  'رقم الطالب': 'Student ID',
  'الاسم': 'Name',
  'التاريخ': 'Date',
  'الوقت': 'Time',
  'الجهاز': 'Device',
  'لا توجد بصمات': 'No punches found',
  'عرض المزيد': 'Show More',
  'بحث بالاسم أو الرقم': 'Search by name or ID',
  'كل الأقسام': 'All Departments',
  'كل الحالات': 'All Statuses',
  'من': 'From',
  'إلى': 'To',

  // Students & Bulk
  '+ إضافة طالب': '+ Add Student',
  'سحب الطلاب من الأجهزة': 'Pull Students from Devices',
  'القسم': 'Department',
  'الوردية': 'Shift',
  'حضور دائم': 'Always Present',
  'تغيير القسم': 'Change Dept',
  'تغيير الوردية': 'Change Shift',
  'حذف المحدد': 'Delete Selected',
  'إلغاء التحديد': 'Clear',
  'تحديد الكل': 'Select All',
  'لا يوجد طلاب — اضغط «سحب الطلاب من الأجهزة»': 'No students yet — click "Pull Students from Devices"',

  // Departments & Shifts
  'قسّم الطلاب إلى صفوف أو أقسام': 'Organize students into classes or departments',
  '+ إضافة قسم': '+ Add Department',
  'اسم القسم': 'Department Name',
  'عدد الطلاب': 'Students Count',
  'حدد وقت بدء التحضير، ووقت بداية التأخير، ووقت انتهائه': 'Configure prep start, late start, and late cutoff times',
  '+ إضافة وردية': '+ Add Shift',
  'احتساب الغياب': 'Track Absences',
  'مفعّل: من لم يبصم قبل انتهاء وقت التأخير يُحسب غائباً.': 'Enabled: students who do not check in before late cutoff are marked absent.',
  'معطّل بالكامل: لا يظهر الغياب في أي شاشة أو تقرير أو ملف Excel، ومن بصم بعد انتهاء التأخير يُحسب متأخراً.': 'Disabled: absences are hidden across all screens and Excel exports.',
  'اسم الوردية': 'Shift Name',
  'بدء التحضير': 'Prep Start',
  'بداية التأخير': 'Late From',
  'انتهاء التأخير': 'Late Cutoff',
  'الافتراضية': 'Default',
  'جعلها افتراضية': 'Set Default',
  'كيف تُحسب البصمة؟': 'How attendance is calculated:',
  'قبل «بدء التحضير»: لا تُعتبر دخولاً.': 'Before "Prep Start": ignored.',
  'من «بدء التحضير» إلى «بداية التأخير»: حضور في الوقت.': 'From "Prep Start" to "Late From": On Time.',
  'من «بداية التأخير» إلى «انتهاء التأخير»: متأخر، وتُحسب المدة من بداية التأخير.': 'From "Late From" to "Late Cutoff": Late.',
  'بعد «انتهاء التأخير»: غائب.': 'After "Late Cutoff": Absent.',
  'بعد «انتهاء التأخير»: متأخر (الغياب معطّل).': 'After "Late Cutoff": Late (absences disabled).',

  // Reports
  'الدخول': 'Check-In',
  'التأخير': 'Late',
  'لا توجد نتائج': 'No results',
  'ملخص الحضور والتأخير والغياب لكل طالب': 'Monthly summary of attendance, lateness, and absence per student',
  'أيام الحضور': 'Present Days',
  'أيام التأخير': 'Late Days',
  'مجموع التأخير': 'Total Late',
  'أيام الغياب': 'Absent Days',
  'لا توجد بيانات': 'No data available',

  // Settings
  'لغة التطبيق': 'App Language',
  'العربية': 'العربية (Arabic)',
  'أيام الإجازة الأسبوعية': 'Weekend Days',
  'الأحد': 'Sunday', 'الاثنين': 'Monday', 'الثلاثاء': 'Tuesday', 'الأربعاء': 'Wednesday', 'الخميس': 'Thursday', 'الجمعة': 'Friday', 'السبت': 'Saturday',
  'الإجازات الرسمية (تاريخ في كل سطر بصيغة 2026-12-25)': 'Official Holidays (one date per line: 2026-12-25)',
  'المزامنة التلقائية مع الأجهزة': 'Auto-Sync with Devices',
  'متوقفة': 'Disabled', 'كل 30 ثانية': 'Every 30 seconds', 'كل دقيقة': 'Every 1 minute', 'كل 5 دقائق': 'Every 5 minutes',
  'ترميز أسماء الطلاب القادمة من الجهاز (غيّره إذا ظهرت الأسماء مشوهة ثم اضغط «سحب الطلاب»)': 'Device Name Encoding (change if names look garbled then pull students)',
  'تلقائي': 'Auto',
  'التشغيل التلقائي مع الجهاز': 'Launch on Windows Startup',
  'عند التفعيل يبدأ HawazinTime تلقائياً بمجرد تشغيل ويندوز.': 'Automatically starts HawazinTime when Windows boots.',
  'التشغيل في الخلفية عند الإغلاق (أيقونة جنب الساعة)': 'Run in Background (System Tray)',
  'عند إغلاق النافذة يبقى التطبيق يعمل في شريط المهام ليبقى بوت التيليجرام والمزامنة شغالين.': 'Keeps Telegram bot and auto-sync running in the system tray when window is closed.',
  'إشعارات ويندوز (Desktop Notifications)': 'Windows Desktop Notifications',
  'تنبيهات في زاوية الشاشة عند وصول بصمات جديدة أو توفر تحديث أو انضمام مستخدم للبوت.': 'Show native alerts for new punches, updates, and Telegram bot events.',
  'قفل التطبيق بكلمة مرور': 'App Password Lock',
  'يطلب كلمة مرور عند فتح التطبيق مع زر قفل سريع في الأعلى.': 'Requires a password on launch and adds a quick Lock button.',
  'كلمة مرور القفل': 'Lock Password',
  'اكتب كلمة المرور هنا': 'Enter password here',
  'حفظ الإعدادات': 'Save Settings',
  'مجلد البيانات: ': 'Data folder: ',
  'HawazinTime مقفل': 'HawazinTime is Locked',
  'أدخل كلمة المرور للمتابعة': 'Enter your password to unlock',
  'كلمة المرور': 'Password',
  'فتح التطبيق': 'Unlock',
  'كلمة المرور غير صحيحة': 'Incorrect password',

  // Appearance
  'خصّص وضع الإضاءة ولون التطبيق والتدرّج اللوني بما يناسبك': 'Customize theme mode, accent color, and gradients',
  'وضع المظهر': 'Theme Mode',
  'فاتح (Light)': 'Light',
  'داكن (Dark)': 'Dark',
  'اللون الأساسي للتطبيق': 'Accent Color',
  'بنفسجي': 'Purple', 'أخضر': 'Green', 'أزرق': 'Blue', 'أحمر': 'Crimson', 'فيروزي': 'Teal',
  'التدرّج اللوني': 'Color Gradients',
  'مفعّل: استخدام تدرّجات لونية ناعمة في الشريط العلوي والأزرار.': 'Enabled: smooth color gradients on header and buttons.',
  'معطّل: استخدام ألوان ثابتة مسطّحة بدون تدرّج.': 'Disabled: clean flat solid colors without gradients.',
  'استعادة المظهر الافتراضي': 'Reset Default Appearance',

  // Telegram Bot
  'استقبال طلبات التقارير وإرسال ملفات Excel تلقائياً عبر تيليجرام': 'Receive report requests and send Excel files automatically via Telegram',
  'تفعيل بوت التيليجرام ': 'Enable Telegram Bot ',
  'تفعيل بوت التيليجرام': 'Enable Telegram Bot',
  'متوقف': 'Stopped',
  'جاري الاتصال...': 'Connecting...',
  'البوت يعمل تلقائياً مع تشغيل التطبيق.': 'Bot runs automatically with the app.',
  'البوت متوقف — فعّله لتعديل الإعدادات وتشغيله.': 'Bot is stopped — enable it to edit settings and start.',
  'كلمة مرور البوت': 'Bot Password',
  'توكن البوت (Bot Token)': 'Bot Token',
  'الصق توكن البوت من @BotFather': 'Paste Bot Token from @BotFather',
  'إرسال التقرير اليومي تلقائياً': 'Automatic Daily Report',
  'يرسل البوت التقرير تلقائياً كل يوم دوام في الوقت المحدد لجميع من في القائمة البيضاء.': 'Automatically sends daily report at the scheduled time to all whitelisted users.',
  'وقت الإرسال اليومي': 'Daily Send Time',
  'نوع الملف المرسل': 'Report Type',
  'ملف التحضير الكامل': 'Full Attendance Sheet',
  'ملف الحضور': 'Present Report',
  'ملف التأخير': 'Late Report',
  'ملف الغياب': 'Absence Report',
  'حفظ إعدادات البوت': 'Save Bot Settings',
  'استعادة الإعدادات الافتراضية': 'Reset Bot Defaults',
  '+ إضافة معرّف يدوياً': '+ Add Chat ID',
  'مسح القائمة': 'Clear List',
  'المعرّف (Chat ID)': 'Chat ID',
  'اسم المستخدم': 'Username',
  'إزالة': 'Remove',
  'لا يوجد مستخدمون في القائمة البيضاء بعد. أي شخص يرسل كلمة المرور الصحيحة للبوت يُضاف هنا تلقائياً.': 'No whitelisted users yet. Anyone who sends the correct password to the bot is added here automatically.',

  // Activity Log
  'مسح السجل': 'Clear Log',
  'كل التصنيفات': 'All Categories',
  'المزامنة': 'Sync', 'تيليجرام': 'Telegram', 'التعديلات': 'Edits',
  'بحث في السجل...': 'Search logs...',
  'التاريخ والوقت': 'Date & Time',
  'التصنيف': 'Category',
  'التفاصيل': 'Details',
  'لا توجد أحداث مسجّلة بعد': 'No activity logged yet',

  // Backup & Updates
  'حفظ نسخة احتياطية': 'Save Backup',
  'استرجاع نسخة': 'Restore Backup',
  'فتح مجلد النسخ التلقائي': 'Open Auto-Backups Folder',
  'بيانات تجريبية': 'Demo Data',
  'لتجربة البرنامج بدون أجهزة: يضيف 40 طالباً وبصمات آخر 5 أيام.': 'For testing without devices: adds 40 sample students and 5 days of punches.',
  'إضافة بيانات تجريبية': 'Add Demo Data',
  'حذف البصمات والطلاب': 'Clear Students & Punches',
  'يحذف كل الطلاب والبصمات المحفوظة في البرنامج فقط (لا يمس الجهاز). الأجهزة والإعدادات تبقى.': 'Deletes saved students and punches from the app only (does not affect devices).',
  'حذف البيانات': 'Delete Data',
  'فحص وتثبيت التحديثات الجديدة تلقائياً من GitHub': 'Check and install updates automatically from GitHub',
  'الإصدار الحالي من التطبيق': 'Current App Version',
  'فحص وجود تحديثات': 'Check for Updates',
  'جاري فحص التحديثات من GitHub...': 'Checking GitHub for updates...',
  'تحميل وتثبيت التحديث الآن': 'Download & Install Update',
  'سيتم إغلاق التطبيق وتحديثه وإعادة تشغيله تلقائياً بعد اكتمال التحميل.': 'The app will close, update, and relaunch automatically once downloaded.',

  // Modals & Common
  'حفظ': 'Save', 'إغلاق': 'Close', 'نعم، احذف': 'Yes, Delete', 'نعم، امسح': 'Yes, Clear',
  'إضافة جهاز': 'Add Device', 'تعديل الجهاز': 'Edit Device', 'حذف الجهاز': 'Delete Device',
  'إضافة طالب': 'Add Student', 'تعديل الطالب': 'Edit Student', 'حذف الطالب': 'Delete Student',
  'إضافة قسم': 'Add Department', 'تعديل القسم': 'Edit Department', 'حذف القسم': 'Delete Department',
  'إضافة وردية': 'Add Shift', 'تعديل الوردية': 'Edit Shift',
  'رقم الطالب (نفس رقمه في الجهاز)': 'Student ID (same as on device)',
  'الرقم التسلسلي (اختياري)': 'Serial Number (optional)',
  'وقت بدء التحضير': 'Prep Start Time',
  'وقت بداية احتساب التأخير': 'Late Start Time',
  'وقت انتهاء التأخير': 'Late Cutoff Time',
  'القسم الجديد': 'New Department',
  'الوردية الجديدة': 'New Shift',
  'تم حفظ الإعدادات': 'Settings saved',
  'تمت استعادة المظهر الافتراضي': 'Default appearance restored',
  'تمت استعادة الترتيب الافتراضي': 'Default layout restored',
  'تم حفظ إعدادات البوت': 'Bot settings saved',
  'التطبيق على أحدث إصدار': 'App is up to date',
  'تم مسح سجل النشاط': 'Activity log cleared',
  'العودة للرئيسية': 'Back to Home'
};

const PATTERNS = [
  [/^اليوم — (\S+) (\d{4}-\d{2}-\d{2})$/, (_, d, dt) => `Today — ${EXACT[d] || d} ${dt}`],
  [/^من (\d{4}-\d{2}-\d{2}) إلى (\d{4}-\d{2}-\d{2})$/, (_, a, b) => `From ${a} to ${b}`],
  [/^المسجلون في البصمة: (\d+)$/, (_, n) => `Registered students: ${n}`],
  [/^إجمالي (\d+) بصمة$/, (_, n) => `Total ${n} punches`],
  [/^تم تحديد (\d+) طالب$/, (_, n) => `${n} selected`],
  [/^القائمة البيضاء \((\d+)\)$/, (_, n) => `Whitelist (${n})`],
  [/^آخر (\d+) حدث مسجّل في التطبيق$/, (_, n) => `Latest ${n} logged events`],
  [/^يعمل \(@(.+)\)$/, (_, u) => `Running (@${u})`],
  [/^يعمل$/, () => 'Running'],
  [/^يتوفر تحديث جديد: v(.+)$/, (_, v) => `New update available: v${v}`],
  [/^جاري تحميل التحديث\.\.\. (\d+)%$/, (_, p) => `Downloading update... ${p}%`],
  [/^التطبيق محدّث لأحدث إصدار \(v(.+)\)$/, (_, v) => `App is up to date (v${v})`],
  [/^لا توجد إصدارات منشورة بعد على GitHub — أنت على الإصدار الحالي \(v(.+)\)$/, (_, v) => `No releases on GitHub yet — current version (v${v})`],
  [/^\+ (.+)$/, (_, s) => EXACT[s] ? '+ ' + EXACT[s] : '+ ' + s],
  [/^⋮⋮ (.+)$/, (_, s) => EXACT[s] ? '⋮⋮ ' + EXACT[s] : '⋮⋮ ' + s],
  [/^(\d+) س (\d+) د$/, (_, h, m) => `${h}h ${m}m`],
  [/^(\d+) د$/, (_, m) => `${m}m`],
  [/^(\S+) — جهاز (.+)$/, (_, id, dv) => `${id} — Device ${dv}`],
  [/^(.+) — نسبة الحضور: ([\d.]+)% \((\d+) من (\d+)\)$/, (_, n, p, c, t) => `${n} — Attendance: ${p}% (${c} of ${t})`],
  [/^(في الوقت|متأخر|غائب|متصل|غير متصل): (\d+) \(([\d.]+)%\)$/, (_, l, v, p) => `${EXACT[l] || l}: ${v} (${p}%)`],
  [/^(في الوقت|متأخر|غائب|متصل|غير متصل): $/, (_, l) => `${EXACT[l] || l}: `],
  [/^تم تطبيق ترتيب: (.+)$/, (_, l) => `Applied layout: ${EXACT[l] || l}`],
  [/^تغيير قسم (\d+) طالب$/, (_, n) => `Change department for ${n} student(s)`],
  [/^تغيير وردية (\d+) طالب$/, (_, n) => `Change shift for ${n} student(s)`]
];

function tr(str) {
  if (!str || typeof str !== 'string') return str;
  const trimmed = str.trim();
  if (!trimmed) return str;
  if (EXACT[trimmed]) return str.replace(trimmed, EXACT[trimmed]);
  for (const [re, fn] of PATTERNS) {
    if (re.test(trimmed)) return str.replace(trimmed, trimmed.replace(re, fn));
  }
  return str;
}

function translateDOM(root) {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const v = node.nodeValue;
    if (v && /[\u0600-\u06FF]/.test(v)) {
      const nv = tr(v);
      if (nv !== v) node.nodeValue = nv;
    }
  }
  root.querySelectorAll('[placeholder],[title],[data-tip]').forEach(el => {
    ['placeholder', 'title', 'data-tip'].forEach(attr => {
      const val = el.getAttribute(attr);
      if (val && /[\u0600-\u06FF]/.test(val)) {
        const nv = tr(val);
        if (nv !== val) el.setAttribute(attr, nv);
      }
    });
  });
}

window.I18N = { tr, translateDOM };
})();
