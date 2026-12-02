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

## 4. Ваня: Crew на его iPhone и выпуск версий в TestFlight

Приложение одно: **AIA Crew** в твоём аккаунте. Ваня ставит его из TestFlight и при первом запуске вводит адрес своего сервера. Сверено с документацией Apple 2026-12-02.

**Какие ключи нужны Ване**

- **Для выпуска версий: никаких.** Ваня двигает ветку `release` на GitHub: он уже admin организации AIA-devs и репозитория `crew`. Сейчас сборка Xcode Cloud стартует только вручную. Ты один раз включаешь автозапуск при изменении `release` (шаг В), и пуш в `release` сам даёт сборку в TestFlight.
- **Ключ App Store Connect API ему не нужен.** Агенты Вани видят результат сборки на GitHub, в статусе коммита (раздел «Статус сборки для агентов Вани» ниже).
- **Для уведомлений на его сервере: нужен APNs-ключ.** Apple принимает пуши для приложения, подписанного твоей командой, только с ключом твоей команды. Создать такой ключ можешь только ты. Делаешь отдельный ключ для Вани (шаг Г): его можно отозвать, не трогая свой. Без ключа приложение у Вани работает, пока открыто, но без уведомлений и значка.

### Что делаешь ты (около 15 минут, в браузере на Mac)

**А. Пригласить Ваню в App Store Connect**

Внутренний тестер TestFlight обязан быть пользователем App Store Connect.

1. appstoreconnect.apple.com → **Users and Access** → **People** → **+** (слева вверху).
2. Имя, фамилия и email Вани. Его Apple ID может быть на другой почте: войти можно с любым.
3. Role: **Developer**, больше ничего не отмечать → **Next**. Apps: только **AIA Crew** → **Invite**.
4. Ване придёт письмо, приглашение живёт 3 дня. Шаг Б — после того как он его принял.

**Б. Добавить Ваню в группу TestFlight**

1. **Apps** → **AIA Crew** → вкладка **TestFlight** → слева под **Internal Testing** группа **Me**.
2. **+** рядом с **Testers** → отметить Ваню → **Add**.

Сборки Xcode Cloud уже попадают в группу Me. Ваня получит текущую и все следующие.

**В. Автозапуск сборки от пуша в `release`**

Сейчас автозапуска нет; проверено через API 2026-12-02. Workflow сохранён 2026-12-02 в 03:43 по Тбилиси с одним условием: **Manual Start** для ветки `release`, без **Branch Changes**. Все четыре сборки запущены вручную (`startReason: MANUAL`): первая — кнопкой Start Build при настройке, остальные — агентом через `scripts/asc.ts start` после каждого пуша. Сами по себе после пуша сборки не запускались ни разу.

1. **Apps** → **AIA Crew** → вкладка **Xcode Cloud** → в боковой панели workflow **Internal TestFlight Build** → редактировать. То же самое можно сделать в Xcode: ⌘9 → **Cloud** → правый клик по workflow → **Edit Workflow…**
2. **Start Conditions** → **+** → **Branch Changes** → **Custom Branches** → `release`. Существующее **Manual Start** не удалять → **Save**.
3. Сказать своему агенту (Claude Workers): «сборка теперь стартует сама от пуша в release». Тогда он перестанет запускать её вручную, иначе каждая версия соберётся дважды.

**Г. APNs-ключ для сервера Вани**

1. developer.apple.com/account → **Certificates, IDs & Profiles** → **Keys** → **+**.
2. Key Name `Crew Push Vanya`. Отметить **Apple Push Notifications service (APNs)** → **Configure**.
3. Environment: **Production** (TestFlight работает только с ним). Тип: **Topic Specific** → отметить `dev.aiadevs.crew` и `dev.aiadevs.crew.voip`, если он есть в списке → Save → Continue → **Register**.
4. **Download** `AuthKey_<KeyID>.p8`. Скачать можно только один раз.
5. Передать Ване:
   - **Key ID** (на той же странице) и **Team ID** `KMW2MBWU83`. Они не секретные: можно обычным сообщением.
   - Сам файл .p8 — только из рук в руки: AirDrop, когда вы рядом, иначе одноразовая ссылка 1Password или Bitwarden Send с коротким сроком. Не по почте, не в Telegram или Slack, не в GitHub и не в чат агента.
6. Когда Ваня скажет, что ключ стоит на сервере, удалить `.p8` из Загрузок. Если ключ утёк или больше не нужен: **Keys** → `Crew Push Vanya` → **Revoke**. Отключатся только уведомления на сервере Вани, твои работают дальше.

Если варианта Topic Specific нет: Team Scoped, тоже только Production. Таких ключей Apple разрешает не больше двух на окружение, и твой ключ, вероятно, уже занимает одно место.

**GitHub: ничего делать не надо.** Ваня — admin организации, ветка `release` не защищена (на бесплатном плане GitHub защиту веток в приватных репозиториях не даёт). Приложение Xcode Cloud в организации установлено для всех репозиториев.

### Что делает Ваня

1. Принимает письмо-приглашение App Store Connect, входит своим Apple ID.
2. Ставит свой Crew на свой сервер по `README.md`, шаги 1–7. HTTPS через `tailscale serve`, адрес вида `https://<сервер>.<tailnet>.ts.net:8443`.
3. iPhone: **Tailscale** с входом в **свой** tailnet. Потом приложение **TestFlight** (из App Store) → письмо-приглашение от TestFlight → **View in TestFlight** → **Crew** → **Install**, включить **Automatic Updates**. Принимать приглашение лучше тем Apple ID, что стоит на телефоне: тестер привязывается к одному Apple ID.
4. Открывает Crew и вводит адрес `wss://<сервер>.<tailnet>.ts.net:8443/ws`. Сменить его потом можно в Settings.
5. Уведомления. Его агент открывает окно секрета (T3, доставка файлом), Ваня вставляет туда содержимое `.p8`. Дальше на сервере:
   ```sh
   node --no-warnings scripts/install-apple-key.ts apns <KeyID> <файл из окна секрета>
   ```
   В `~/.config/crew/crew.env`:
   ```sh
   CREW_APNS_KEY_FILE=~/.config/crew/keys/apns-AuthKey_<KeyID>.p8
   CREW_APNS_KEY_ID=<KeyID>
   CREW_APNS_TEAM_ID=KMW2MBWU83
   ```
   Затем `systemctl --user restart crew`, открыть Crew на телефоне, `crew devices` (телефон с `production`) и `crew push-test` (`200 OK`, уведомление пришло). Полученную копию `.p8` удалить. Подробности — `README.md`, шаг 8.
6. Выпуск новой версии: проверенный `main` → `git push origin main:release`. Ветку только двигать вперёд, никаких `--force` и веток мимо `main`. Через 5–10 минут новая сборка появляется в TestFlight у обоих.

### Статус сборки для агентов Вани

**Без ключа, через GitHub.** Xcode Cloud сам пишет результат на коммит в `AIA-devs/crew`: статус `Crew | Internal TestFlight Build` (`pending`, затем `success` или `failure`) и проверку `Crew | Internal TestFlight Build | Archive - iOS` с числом ошибок и предупреждений. Агенту Вани хватает его доступа к GitHub:

```sh
gh api repos/AIA-devs/crew/commits/release/status --jq '.statuses[] | select(.context | startswith("Crew |")) | "\(.state) \(.description) \(.updated_at)"'
gh api repos/AIA-devs/crew/commits/release/check-runs --jq '.check_runs[] | select(.app.slug == "xcode-cloud") | "\(.status) \(.conclusion) \(.output.title)"'
```

Проверено на `release` 2026-12-02: `success succeeded` и `completed success 2 warnings`. На GitHub не видно обработки сборки в TestFlight: это ещё несколько минут после `success`. Когда сборка готова, TestFlight сам присылает Ване уведомление на телефон.

**Если понадобится больше** (состояние сборки в TestFlight, подробности ошибки):

1. Сначала собственный ключ Вани. В App Store Connect он открывает свой профиль → **Generate API Key**. Ключ получает права его роли Developer, то есть только чтение. Скачивает его он сам, так что передавать ничего не нужно. Оговорки:
   - работает, только если ты не снял у него галочку **Generate Individual API Keys**;
   - работает ли это на Individual-аккаунте, Apple не пишет;
   - `scripts/asc.ts` пока умеет только командные ключи. Для личного в токене вместо `iss` (Issuer ID) нужен `sub: "user"`, это небольшая доработка.
2. Если не выйдет — командный ключ от тебя: **Users and Access** → **Integrations** → **App Store Connect API** → **Team Keys** → **+**, Name `Crew Vanya read`, Access **Developer** (только чтение сборок, TestFlight и Xcode Cloud). Передаётся как APNs-ключ в шаге Г5: Key ID и Issuer ID сообщением, файл — AirDrop или одноразовой ссылкой. Отзывается там же, **Revoke**.

### Оговорки

- **Поток сборок общий.** Всё, что выпустит Ваня, через автообновление придёт и тебе, и наоборот. Договоритесь, кто и когда двигает `release`.
- **Сервер и приложение должны совпадать.** Новая сборка может ждать от сервера новых сообщений протокола. Перед выпуском обновить оба сервера (`git pull`, `npm ci`, `npm run build`, перезапуск crew) до `main` не старее `release`.
- **Чего Ваня не сможет.** Аккаунт у тебя Individual: приглашённые в App Store Connect не входят в команду разработчика. Значит, Ваня не создаст ключи и сертификаты, не подпишет сборку из своего Xcode, а по ответу поддержки Apple может и не увидеть Xcode Cloud в Xcode. Выпускать через пуш в `release` это не мешает. Запускать сборки руками на сайте он сможет только с ролью App Manager (у Developer доступ к Xcode Cloud только на чтение), и на Individual-аккаунте это не гарантировано. Если когда-нибудь понадобится полноценная команда — нужен аккаунт Organization.
- **Сборки живут 90 дней.** Через 90 дней после загрузки сборка перестаёт открываться; новая версия продлевает срок.
- **Лимит Xcode Cloud.** 25 часов сборок в месяц на весь аккаунт; одна сборка занимает около 5 минут.
- **Подписка.** Если не продлить Apple Developer Program (99 USD в год), TestFlight и уведомления остановятся у обоих.
- **Звонки при закрытом приложении** (этап M2, ещё не сделан) пойдут через тему `dev.aiadevs.crew.voip`. Если в шаге Г её не было в списке, для M2 понадобится новый ключ Вани с ней или Team Scoped.

## 5. Карточки вопросов на экране блокировки

Вопрос от агента приходит не обычным уведомлением, а карточкой на экране блокировки (как заказ такси). Один раз до первой карточки:

**Broadcast для уведомлений** (один раз, около минуты на Mac; через API App Store Connect это не включить)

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
