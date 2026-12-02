# Crew на iPhone: что сделать Андрею

## 1. Apple Developer (99 USD в год)

Нужен для уведомлений и звонков при закрытом приложении. Делается на iPhone, минут 10.

1. App Store → установить приложение **Apple Developer**.
2. Открыть → **Account** → войти своим Apple ID (тот же, что на телефоне).
3. **Enroll Now** → тип **Individual**. Имя и фамилия латиницей, как в паспорте; адрес и телефон.
4. Оплатить 99 USD (подписка, продлевается сама).
5. Ждать письмо **Welcome to the Apple Developer Program**: от нескольких минут до двух дней. Как пришло — сказать агенту.

Если в приложении нет кнопки Enroll: то же самое на сайте developer.apple.com/programs/enroll.

После активации агент проведёт ещё минут на 15: создать два ключа и передать их через окно секрета (не в чат).

## 2. Поставить Crew на iPhone сейчас, бесплатно

Работает без платного аккаунта, но только пока приложение открыто: без уведомлений и входящих звонков. Подпись живёт 7 дней, потом шаг 7 повторить.

**На Mac один раз:**

1. App Store → **Xcode** (бесплатно, около 15 ГБ). Нужна свежая macOS: Xcode 26 требует macOS 15.6 или новее, последние версии — macOS 26.2. Если Xcode не ставится, сказать агенту, какая версия macOS.
2. Запустить Xcode, на первом экране отметить платформу **iOS** и дождаться загрузки.
3. Xcode → **Settings** → **Accounts** → **+** → **Apple ID** → войти.
4. Установить **GitHub Desktop** (desktop.github.com), войти в GitHub, **Clone repository** → `AIA-devs/crew`.
5. В Finder открыть папку `crew/ios` → двойной клик по **Crew.xcodeproj**.
6. Слева кликнуть синюю иконку **Crew** → вкладка **Signing & Capabilities** → **Team**: выбрать «Имя (Personal Team)». Если красная ошибка про Bundle Identifier, дописать в его конец `.andrei` и подождать, пока ошибка уйдёт.

**На iPhone один раз:**

- Подключить к Mac кабелем, нажать «Доверять этому компьютеру».
- Настройки → Конфиденциальность и безопасность → **Режим разработчика** → включить, телефон перезагрузится.
- Tailscale включён (как для Crew в браузере).

**Поставить и обновлять:**

7. В Xcode сверху выбрать свой iPhone и нажать **▶︎**. Обновление: в GitHub Desktop **Fetch origin → Pull**, потом снова **▶︎**.
8. Первый раз iPhone скажет «Ненадёжный разработчик»: Настройки → Основные → **VPN и управление устройством** → свой Apple ID → **Доверять**. Потом открыть Crew.

После первого раза можно без кабеля: Xcode → Window → Devices and Simulators → свой iPhone → **Connect via network**.

## 3. После письма Welcome: около 15 минут на Mac

Делать по порядку. Сайты Apple на английском, названия кнопок даны как там.

**А. Ключ для уведомлений (APNs)**

1. developer.apple.com/account → **Certificates, IDs & Profiles** → **Keys** → **+**.
2. Key Name: `Crew Push`. Отметить **Apple Push Notifications service (APNs)** → **Configure**: Environment **Sandbox & Production**, Key Restriction **Team Scoped (All Topics)** → Save → Continue → **Register**.
3. **Download**: скачается файл `AuthKey_….p8`. Скачать можно только один раз, не терять.
4. Сказать агенту обычным сообщением два кода (они не секретные): **Key ID** (10 символов, на этой же странице) и **Team ID** (developer.apple.com/account → Membership details).
5. Агент пришлёт окно секрета «APNs key»: открыть файл .p8 в TextEdit, скопировать всё, вставить.

**Б. Ключ App Store Connect API** (агенты по нему видят сборки TestFlight и запускают их)

1. appstoreconnect.apple.com → **Users and Access** → **Integrations** → **App Store Connect API**. В первый раз: **Request Access**, согласиться.
2. **Team Keys** → **+** → Name `Crew agents`, Access **App Manager** → **Generate**.
3. **Download API Key** (тоже один раз): файл `AuthKey_….p8`.
4. Сообщением: **Key ID** этого ключа и **Issuer ID** (вверху страницы). Файл — в окно секрета «App Store Connect key», как в шаге А5.

После А и Б агент за несколько минут переключит проект на платный аккаунт и выложит код. Дальше:

**В. Xcode Cloud (сборки сами попадают в TestFlight)**

1. GitHub Desktop → **Fetch origin → Pull**. Открыть `crew/ios/Crew.xcodeproj`.
2. Меню **Integrate → Create Workflow…** (или ⌘9 → вкладка **Cloud** → **Get Started**). Выбрать **Crew** → Next.
3. Xcode предложит создать приложение в App Store Connect. Name: `AIA Crew` (просто «Crew» в App Store занято; на телефоне всё равно будет «Crew»; если и это занято — любое другое). Bundle ID `dev.aiadevs.crew`. **Complete**.
4. **Grant Access** к GitHub: в браузере поставить «Xcode Cloud» в организацию **AIA-devs**, только репозиторий **crew** → вернуться в Xcode.
5. Workflow: Start Conditions → **Branch Changes**, ветка `release` (агент обновляет её только на крупных этапах). Actions → только **Archive – iOS**, Deployment Preparation **TestFlight (Internal Testing Only)**. Post-Actions → **+ → TestFlight Internal Testing** → в Groups **+** создать группу `Me` и добавить себя. **Save**.
6. **Start Build**. Минут 10–15, потом придёт письмо, что сборка в TestFlight.

**Г. iPhone**

1. Если стоит бесплатная версия Crew — удалить её.
2. App Store → **TestFlight** → войти тем же Apple ID → **Crew** → **Install**. В TestFlight у Crew включить **Automatic Updates**.
3. Открыть Crew, разрешить уведомления. Агент пришлёт пробное уведомление — сказать, дошло ли.

Дальше новые версии ставятся сами; Mac и кабель больше не нужны.

## 4. Карточки вопросов на экране блокировки

Вопрос от агента приходит не обычным уведомлением, а карточкой на экране блокировки (как заказ такси). Один раз до первой карточки:

**Д. Broadcast для уведомлений** (если агент попросит сделать это самому, около минуты на Mac)

1. developer.apple.com/account → **Certificates, IDs & Profiles** → **Identifiers** → `dev.aiadevs.crew`.
2. В списке Capabilities у **Push Notifications** включить **Broadcast** (кнопка **Configure** или **Edit**) → **Save**.
3. Сказать агенту. Пока этого нет, вопросы приходят обычным уведомлением, как раньше.

**Как это выглядит**

- Карточка одна на все вопросы: агент, задача, вопрос, рекомендация и кнопки **Yes** и варианты ответа. Если вопросов несколько, справа счётчик `1 / 2`; после ответа карточка показывает следующий вопрос.
- Ответ кнопкой уходит сразу, приложение открывать не нужно. Ответили на Mac или в приложении — карточка обновится или исчезнет сама.
- Тап по карточке мимо кнопок открывает Crew на этом вопросе: там ответ словами или голосом.
- На первой карточке iPhone может спросить, разрешить ли Live Activities от Crew: нажать **Разрешить**.
- Выключить: Настройки → Crew → **Live Activities**. Тогда вопросы снова приходят обычным уведомлением; его кнопки **Yes** и **Answer** видны по долгому нажатию.
- Проверка: агент присылает пробную карточку (`crew push-test --card`); её кнопки ничего не отправляют, она исчезнет сама через две минуты.
