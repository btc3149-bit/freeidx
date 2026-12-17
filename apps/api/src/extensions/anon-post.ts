/**
 * 匿名发帖插件（idx_anon_post）：
 *  - 后台「插件中心」启用后生效（出厂停用）；
 *  - 还需在用户组编辑页为用户组勾选「匿名发帖」(bbs_group.allowanonymous)，该组成员发帖页才出现匿名选项；
 *  - 行为侧接在核心写路径（modules/write/core.ts：权限门控 + 匿名列落库）与公开读路径
 *    （各 DTO 经 core/anon.ts 的 publicAuthor 脱敏）；
 *  - 配置键 ext:idx_anon_post:config.default_name = 默认匿名昵称（用户留空时使用）。
 */
import type { ExtensionManifest, ExtSchema } from '@freeidx/shared';
import type { ExtensionApi, ExtensionModule } from '../core/extensions/registry';
import { L } from '../core/i18n';

export const ANON_EXT_ID = 'idx_anon_post';

export const ANON_MANIFEST: ExtensionManifest = {
  id: ANON_EXT_ID,
  name: L(
    '匿名发帖',
    '匿名發帖',
    'Anonymous Posting',
    'Анонимные публикации',
    'โพสต์ไม่ระบุตัวตน',
    'Anonyme Beiträge',
    '匿名投稿',
    '익명 게시',
    'Publicación anónima',
    'Publication anonyme',
  ),
  version: '1.0.0',
  installed: 1,
  enable: 0, // 出厂停用：后台「插件中心」启用后才生效
  capabilities: { anonymousThread: true },
};

const ANON_SCHEMA: ExtSchema = {
  brief: L(
    '匿名发帖：允许指定用户组匿名发表主题，可自定义匿名昵称，头像随机分配并隐藏全部作者信息。',
    '匿名發帖：允許指定使用者組匿名發表主題，可自訂匿名暱稱，頭像隨機分配並隱藏全部作者資訊。',
    'Anonymous posting: lets allowed groups publish threads anonymously with a custom display name and a randomly assigned avatar, hiding all author details.',
    'Анонимные публикации: разрешённые группы могут создавать темы анонимно с собственным ником и случайным аватаром — все данные автора скрыты.',
    'โพสต์ไม่ระบุตัวตน: อนุญาตให้กลุ่มที่กำหนดโพสต์กระทู้แบบไม่ระบุตัวตน ตั้งชื่อเล่นเองได้ และสุ่มรูปโปรไฟล์พร้อมซ่อนข้อมูลผู้เขียนทั้งหมด',
    'Anonyme Beiträge: erlaubte Gruppen können Themen anonym mit eigenem Anzeigenamen und zufällig zugewiesenem Avatar veröffentlichen — alle Autorendaten bleiben verborgen.',
    '匿名投稿：許可されたグループが匿名でスレッドを投稿できます。匿名ニックネームを設定でき、アイコンはランダムに割り当てられ、投稿者情報はすべて隠されます。',
    '익명 게시: 허용된 그룹이 익명으로 스레드를 게시할 수 있으며, 익명 닉네임을 직접 정하고 아바타는 무작위로 배정되며 작성자 정보는 모두 숨겨집니다.',
    'Publicación anónima: los grupos permitidos pueden publicar temas de forma anónima con un nombre propio y un avatar asignado al azar, ocultando todos los datos del autor.',
    'Publication anonyme : les groupes autorisés peuvent publier des sujets anonymement avec un nom d’affichage personnalisé et un avatar attribué au hasard, en masquant toutes les informations sur l’auteur.',
  ),
  intro: L(
    '启用后，还需到「用户管理 → 用户组编辑 → 用户权限」为对应用户组勾选「匿名发帖」，该组成员发帖页才会出现匿名选项。匿名主题对外隐藏作者用户名、头像与主页入口（真实身份仅保留在后台数据中）；匿名昵称留空时使用下方默认名称，头像每次发帖随机生成。',
    '啟用後，還需到「使用者管理 → 使用者組編輯 → 使用者權限」為對應使用者組勾選「匿名發帖」，該組成員發帖頁才會出現匿名選項。匿名主題對外隱藏作者使用者名稱、頭像與主頁入口（真實身分僅保留在後台資料中）；匿名暱稱留空時使用下方預設名稱，頭像每次發帖隨機生成。',
    'After enabling, also tick “Anonymous posting” for the target group under Users → Edit group → User permissions — only members of those groups see the anonymous option on the compose page. Anonymous threads hide the author’s username, avatar and profile link everywhere (the real identity stays only in admin data). An empty anonymous name falls back to the default below; the avatar is generated randomly for each post.',
    'После включения отметьте «Анонимные публикации» для нужной группы в разделе «Пользователи → Редактировать группу → Права пользователя» — только участники этих групп увидят анонимный режим на странице создания темы. В анонимных темах имя, аватар и ссылка на профиль автора скрыты везде (реальная личность остаётся только в данных админки). Пустой анонимный никнейм заменяется именем ниже; аватар генерируется случайно для каждой темы.',
    'หลังเปิดใช้งาน ต้องไปที่ "ผู้ใช้ → แก้ไขกลุ่ม → สิทธิ์ผู้ใช้" แล้วติ๊ก "โพสต์ไม่ระบุตัวตน" ให้กลุ่มที่ต้องการ สมาชิกกลุ่มนั้นจึงจะเห็นตัวเลือกไม่ระบุตัวตนในหน้าโพสต์ กระทู้ไม่ระบุตัวตนจะซ่อนชื่อผู้ใช้ รูปโปรไฟล์ และลิงก์โปรไฟล์ของผู้เขียนทุกที่ (ตัวตนจริงเก็บไว้ในข้อมูลหลังบ้านเท่านั้น) หากเว้นชื่อเล่นว่างจะใช้ชื่อเริ่มต้นด้านล่าง รูปโปรไฟล์จะสุ่มสร้างใหม่ทุกครั้งที่โพสต์',
    'Nach der Aktivierung muss unter „Benutzer → Gruppe bearbeiten → Benutzerrechte“ für die gewünschte Gruppe „Anonyme Beiträge“ angehakt werden — nur deren Mitglieder sehen die anonyme Option auf der Verfassen-Seite. Anonyme Themen blenden Benutzername, Avatar und Profillink überall aus (die echte Identität bleibt nur in den Admin-Daten). Ein leerer anonymer Name fällt auf den Standard unten zurück; der Avatar wird für jeden Beitrag zufällig erzeugt.',
    '有効にした後、「ユーザー管理 → ユーザーグループ編集 → ユーザー権限」で対象グループの「匿名投稿」にチェックを入れると、そのグループのメンバーの投稿ページに匿名オプションが表示されます。匿名スレッドでは投稿者のユーザー名・アイコン・プロフィールへのリンクがすべて非表示になります（実際の身元は管理データにのみ保持）。匿名ニックネームが空欄の場合は下の既定名を使用し、アイコンは投稿ごとにランダムに生成されます。',
    '활성화한 뒤 "사용자 관리 → 그룹 편집 → 사용자 권한"에서 대상 그룹의 "익명 게시"를 체크해야 해당 그룹 구성원의 작성 페이지에 익명 옵션이 표시됩니다. 익명 스레드는 작성자의 사용자 이름, 아바타, 프로필 링크를 모든 곳에서 숨깁니다(실제 신원은 관리자 데이터에만 보관). 익명 닉네임을 비워 두면 아래 기본 이름을 사용하며, 아바타는 게시할 때마다 무작위로 생성됩니다.',
    'Tras activarlo, marca «Publicación anónima» para el grupo correspondiente en Usuarios → Editar grupo → Permisos de usuario: solo los miembros de esos grupos verán la opción anónima en la página de publicación. Los temas anónimos ocultan el nombre de usuario, el avatar y el enlace al perfil del autor en todas partes (la identidad real solo queda en los datos de administración). Un nombre anónimo vacío usa el nombre predeterminado de abajo; el avatar se genera al azar en cada publicación.',
    'Après l’activation, cochez « Publication anonyme » pour le groupe concerné dans Utilisateurs → Modifier le groupe → Permissions utilisateur : seuls les membres de ces groupes voient l’option anonyme sur la page de rédaction. Les sujets anonymes masquent partout le nom d’utilisateur, l’avatar et le lien vers le profil de l’auteur (l’identité réelle reste uniquement dans les données d’administration). Un nom anonyme vide utilise le nom par défaut ci-dessous ; l’avatar est généré aléatoirement à chaque publication.',
  ),
  fields: [
    {
      key: 'default_name',
      type: 'text',
      label: L(
        '默认匿名昵称',
        '預設匿名暱稱',
        'Default anonymous name',
        'Анонимный никнейм по умолчанию',
        'ชื่อเล่นไม่ระบุตัวตนเริ่มต้น',
        'Standard-Anzeigename',
        '既定の匿名ニックネーム',
        '기본 익명 닉네임',
        'Nombre anónimo predeterminado',
        'Nom anonyme par défaut',
      ),
      placeholder: L(
        '如：匿名用户',
        '如：匿名使用者',
        'e.g. Anonymous user',
        'напр. Анонимный пользователь',
        'เช่น: ผู้ใช้ไม่ระบุชื่อ',
        'z. B. Anonymer Benutzer',
        '例：匿名ユーザー',
        '예: 익명 사용자',
        'p. ej. Usuario anónimo',
        'ex. Utilisateur anonyme',
      ),
      help: L(
        '用户未填写自定义匿名昵称时显示此名称；留空则按站点语言使用内置的「匿名用户」。',
        '使用者未填寫自訂匿名暱稱時顯示此名稱；留空則按站點語言使用內建的「匿名使用者」。',
        'Shown when the user leaves the custom anonymous name empty; leave blank to use the built-in localized “Anonymous user”.',
        'Показывается, если пользователь не указал свой анонимный никнейм; оставьте пустым, чтобы использовать встроенное «Анонимный пользователь» на языке сайта.',
        'แสดงเมื่อผู้ใช้ไม่ได้กรอกชื่อเล่นไม่ระบุตัวตนเอง เว้นว่างเพื่อใช้ "ผู้ใช้ไม่ระบุชื่อ" ตามภาษาของไซต์',
        'Wird angezeigt, wenn der Nutzer keinen eigenen anonymen Namen eingibt; leer lassen für den eingebauten „Anonymer Benutzer“ in der Sitesprache.',
        'ユーザーが匿名ニックネームを入力しない場合に表示されます。空欄の場合はサイト言語の組み込み「匿名ユーザー」を使用します。',
        '사용자가 익명 닉네임을 입력하지 않았을 때 표시됩니다. 비워 두면 사이트 언어의 기본 "익명 사용자"를 사용합니다.',
        'Se muestra cuando el usuario deja vacío el nombre anónimo personalizado; déjalo en blanco para usar el «Usuario anónimo» integrado en el idioma del sitio.',
        'Affiché lorsque l’utilisateur laisse vide le nom anonyme personnalisé ; laissez vide pour utiliser « Utilisateur anonyme » intégré dans la langue du site.',
      ),
    },
  ],
};

export const anonPostModule: ExtensionModule = {
  manifest: ANON_MANIFEST,
  schema: ANON_SCHEMA,
  setup(api: ExtensionApi): void {
    /* 契约 ⑦：启用时随 bootstrap 下发默认匿名昵称（前端发帖页占位提示用）。
       仅启用才装配 → 停用即无该字段，前台零残留；是否可用还取决于用户组 allowanonymous（由 bootstrap 的 me 判定）。 */
    api.contributeBootstrap((ext) => {
      ext[ANON_EXT_ID] = { defaultName: String(api.config.default_name ?? '').trim() };
    });
  },
};
