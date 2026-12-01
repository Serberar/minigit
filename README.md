# Minigit

Nexo entre plataformas git. Haces push a Minigit y él replica el cambio en todas las plataformas del espejo a la vez, sin forzar nunca nada.

```text
              Minigit
                 |
       +---------+---------+
       |         |         |
    GitHub    GitLab    Forgejo    ...
```

Cada plataforma es un **conector independiente**. El núcleo de Minigit no sabe qué plataformas existen: añadir una nueva es escribir un conector y registrarlo.

## Cómo funciona

1. Creas un **espejo** con el repositorio de cada plataforma (al menos dos). Minigit crea un repositorio local (bare) para él.
2. Si el proyecto ya existe en una plataforma, haces la **primera migración** desde ella.
3. Añades el repositorio de Minigit como remoto en tu proyecto y haces `git push minigit main`.
4. Un hook `post-receive` avisa al servidor, que envía el commit a todas las plataformas en paralelo.
5. El resultado aparece en la propia salida de tu `git push` y en la interfaz web.

Regla de resolución: ninguna plataforma gana. Minigit guarda por rama el **commit de referencia común**, el último que está en todas.

| Resultado | Estado | Qué hace Minigit |
| --- | --- | --- |
| Todas van bien | Sincronizado | El commit pasa a ser la referencia común. |
| Alguna falla (red, permisos...) | Pendiente | No toca la referencia. Avisa en qué plataforma falló y permite reintentar solo en esa. |
| Alguna rechaza el cambio porque tiene commits propios | Divergencia | No sobrescribe nada y espera tu decisión (ver [Resolver divergencias](#resolver-divergencias)). |

## Robustez

- **Push con el servidor apagado.** El cambio se queda en Minigit. La interfaz marca la rama como "Sin replicar" (también las ramas nuevas) y Minigit la replica al arrancar, o al pulsar **Sincronizar**.
- **Parada a mitad de una migración.** Mientras dura, el repositorio de Minigit no admite push. Si el servidor se para en medio, al arrancar vacía el repositorio para que se pueda repetir.
- **Un repositorio, un espejo.** No se puede dar de alta un espejo con un repositorio que ya usa otro (aunque esté escrito de otra forma: con o sin `.git`, HTTPS o SSH, mayúsculas): chocarían entre sí.
- **Una sola instancia por carpeta de datos.** Un segundo Minigit sobre los mismos datos no arranca (bloqueo `data/minigit.lock` con latido: si el dueño se cae, otro puede tomar el relevo en unos 30 segundos).
- **Entorno.** Al arrancar comprueba que hay git (y avisa si falta curl). Ignora las variables de git heredadas (`GIT_DIR`...) y nunca usa los gestores de credenciales del sistema: solo los tokens de los conectores.

## Interfaz

La interfaz web (la misma en local y en Render) tiene un menú lateral con Inicio, Cuentas, Este equipo (solo en local), Actividad y Ajustes, y cada proyecto su página con pestañas (Ramas, Código, Commits, Etiquetas, Issues, Pull requests, Personas y Configuración). Cada página tiene su dirección (`#/espejos/<nombre>/configuracion`): se puede recargar, guardar en marcadores y volver atrás.

- **Inicio — el panel de tus proyectos:** todo en una pantalla, por pestañas, sin entrar en la web de ningún servicio. Cada fila solo tiene su casilla: se marcan uno o varios (o *Marcar todos*) y arriba, en una barra que se queda a la vista al bajar, se elige qué hacer con los marcados: *Pasar a Minigit*, *Descargar*, *Abrir en la web*, *Archivar* / *Desarchivar*, *Hacer privado* / *Hacer público* y *Ocultar* / *Mostrar*. Solo se ven las que valen para lo marcado (con cuántos, si no son todos); *Quitar marcas* está junto a la cuenta de marcados. Lo de este ordenador (*Abrir carpeta*, *Conectar una carpeta*) está en Este equipo. Con varios, se hace uno tras otro contando cómo va, y al final dice cuáles fallaron.
  - **Minigit:** los proyectos que lleva Minigit, con cómo están en cada servicio (al día, falta el último cambio, cambios distintos o vacío), su carpeta en este ordenador y lo que te toca hacer (si un servicio tiene cambios distintos, un enlace para elegir cuál vale).
  - **Una pestaña por cada cuenta conectada** (por ejemplo `GitHub · Serberar`), con los repositorios que aún solo están allí: márcalos (o todos) y *Pasar a Minigit*, uno o muchos a la vez en segundo plano. Si hay uno con el mismo nombre en otra cuenta, lo avisa y lo reutiliza.
  - **Compartidos contigo:** los de organizaciones o de otras personas a los que tienes acceso, para trabajar con ellos igual. Los que no uses se pueden *Ocultar*, de uno en uno o todos los de un grupo a la vez ("Ocultar todos los de: …"); se guarda en Minigit (`hidden.json` en su carpeta de datos), no cambia nada en el servicio y con *Ver ocultos* se vuelven a ver.
  - **Archivar y desarchivar, privado o público** desde la app (un proyecto de Minigit, en todos sus servicios a la vez), con un filtro *Ver archivados*.
  - **Descargar** (solo en local) a tu **carpeta de trabajo** (Ajustes; la primera vez la pide), cada uno en su carpeta: los de Minigit desde Minigit (su `origin` es Minigit) y los de una cuenta directamente de su servicio, con el token de la cuenta solo para esa descarga (va por variables de entorno de git: no se queda en la carpeta). Los descargados muestran su carpeta. Si hay carpeta de trabajo, los proyectos del ordenador se buscan en ella.
  - **Hazlo por mí** (solo en la app de escritorio, en Este equipo): *Conectar una carpeta* a un proyecto que se elige de la lista (si no usa git, Minigit hace el `git init` y el primer commit; su `origin` pasa a ser Minigit y se sube todo), y *Abrir carpeta*. La carpeta se elige con la ventana normal de Windows. Antes de hacer nada dice qué va a pasar (cuántos archivos se guardarán) y avisa de `node_modules` sin `.gitignore` o de archivos que suelen llevar contraseñas (`.env`, claves); no deja usar un disco entero, la carpeta de usuario o una del sistema, ni una carpeta metida dentro de otro proyecto. Los comandos para hacerlo a mano están en *Prefiero hacerlo yo*.
  - **+ Nuevo proyecto** (o la tecla `n`): lo crea en tus servicios y, si eliges una carpeta, la deja conectada y sube lo que tenga.
  - Las listas de cada servicio se guardan un minuto (*Actualizar* vuelve a preguntar); lo que ya está en Minigit se calcula siempre al momento.
- **Explorador del repositorio** (lo que hay en Minigit): carpetas y archivos de cualquier rama, etiqueta o commit, con números de línea y su README con formato (los enlaces a otros archivos funcionan; el HTML del README nunca se ejecuta); la historia por páginas, también la de una ruta; el detalle de cada commit con sus archivos y sus diferencias; las etiquetas. Los archivos binarios y los de Git LFS se descargan; los muy grandes se muestran solo al principio.
- **Cuentas:** solo las cuentas conectadas, cada una con su usuario y su estado (conectada, el token falla y por qué: caducado o sin permisos, o el servicio no responde). Sin ninguna, lo dice. Puede haber varias del mismo servicio (por ejemplo dos GitHub y un GitLab): cada una es un destino más para tus proyectos. *Ver sus proyectos* lleva a su pestaña de Inicio; los repositorios de cada cuenta y pasarlos a Minigit están allí.
- **Compartir** (botón en la cabecera de cada espejo): la dirección pública del repositorio en cada plataforma, con su visibilidad, para copiarla de una en una o todas juntas, y el `git clone` de cada una. Si es privado, avisa de que solo lo abrirá quien tenga acceso (se da en la pestaña Personas).
- **Pasar muchos repositorios a Minigit a la vez** (Inicio, en la pestaña de cada cuenta): marca los que quieras, o todos, elige a qué cuentas y si conservan su visibilidad o van todos privados. Los que están archivados en su cuenta se archivan también en las copias (opción marcada por defecto), para que queden iguales. Lo hace Minigit en segundo plano, uno tras otro: puedes cerrar la página y volver, y ver el progreso y el resultado de cada uno (hecho, con avisos o error con su motivo). Un fallo no para los demás, los que ya son espejo se saltan, un nombre ya usado se cambia por uno libre (con el propietario delante), un repositorio vacío también se convierte (el espejo se llena con el primer push) y volver a lanzarlo completa los espejos que se crearon pero no llegaron a copiarse. Se puede cancelar: termina el que está en curso y no empieza más.
- **Ajustes del repositorio en todas las plataformas a la vez** (pestaña Configuración): nombre, descripción, visibilidad, archivado y rama por defecto, con lo que tiene cada plataforma y el resultado de cada una. Al renombrar, el espejo pasa a usar las direcciones nuevas; al cambiar la rama por defecto, Minigit también la cambia (tiene que estar en Minigit). Un repositorio archivado se desarchiva antes de cambiarlo y se archiva al final.
- **Personas** (pestaña de cada espejo): quién tiene acceso en cada plataforma y con qué permiso, e invitaciones pendientes. Invitar a una persona en todas las plataformas a la vez, con su usuario de cada una (el primero se copia en las demás), y quitar acceso o cancelar invitaciones. Tres permisos comunes: lectura, escritura y administración (en GitLab, Reporter, Developer y Maintainer).
- **Issues y pull requests** (pestañas de cada espejo): las de cada plataforma, abiertas o cerradas (las pull requests cerradas incluyen las fusionadas; en GitLab son las merge requests). Las issues se crean en la plataforma elegida y se cierran o reabren desde aquí; las pull requests se muestran (se crean y revisan en cada plataforma). No se sincronizan entre plataformas.
- **Actividad:** todo lo que ha pasado, del más reciente al más antiguo: réplicas de cada rama (push, reintentos, migraciones, resoluciones), cambios en los espejos (altas, renombres, plataformas, ajustes), borrados, personas, issues e incidencias (avisos de plataformas que no se pudieron procesar...). Se filtra por espejo y por tipo, y cada entrada dice si salió bien, a medias o mal, con sus detalles. Se guardan las últimas 20.000 entradas (2.000 con almacenamiento JSON).
- **Este equipo** (solo con Minigit funcionando en el propio ordenador; desplegado en un servidor no existe): busca los proyectos git del disco (los discos en Windows o la carpeta del usuario, o las carpetas de `MINIGIT_LOCAL_ROOTS`), sin entrar en las del sistema, ocultas o `node_modules`, y dice a qué apunta cada remoto: a un espejo de Minigit (por su dirección local o por HTTPS) o a una plataforma (y con qué cuenta puede ser). La búsqueda va en segundo plano con su progreso. **Clonar** un espejo en una carpeta del ordenador (botón "Clonar en este equipo" en la pestaña Ramas; su `origin` es Minigit) y **conectar a Minigit** un proyecto que iba directo a una plataforma: Minigit pasa a ser `origin` (el anterior queda como `plataforma`) o se añade un remoto `minigit`. Si el repositorio de ese proyecto ya forma parte de un espejo, se sugiere ese espejo. Solo se actúa sobre proyectos que la búsqueda haya encontrado. Cada proyecto tiene su página con su **estado** frente a su remoto (cambios sin guardar, nuevos, renombrados, commits por traer y por subir) y las acciones de cada día: **traer cambios** (rebase guardando lo que no está en un commit; si choca, todo queda como estaba), **guardar y subir** (commit y push; si alguien subió antes, trae lo suyo y reintenta), **descartar** un archivo o todos, e **ignorar en este equipo** (`.git/info/exclude`, sin tocar el repositorio). Solo se descartan o ignoran archivos que aparezcan entre los cambios.
- **Tu firma en los commits** (en Ajustes, solo en local): el nombre y el correo de la identidad global de git (`user.name` y `user.email`). Minigit no gestiona identidades por carpeta o por proyecto ni claves SSH: con cada servicio habla con su token, y tus proyectos le hacen push dentro de este equipo; si ya usas SSH con un servicio, sigue funcionando igual.
- Búsqueda de espejos por nombre o repositorio y filtro por estado (divergencias, pendientes, sincronizados).
- **Ajustes**: cómo está configurada la instalación (versión, desde cuándo está en marcha, direcciones, carpeta de datos y si se puede escribir en ella, almacenamiento, versiones de Node y git, registro), los conectores con o sin credenciales, la puesta al día (cada cuánto, cada cuánto consulta las plataformas, la última vuelta y **poner al día ahora**), los avisos por correo (a quién, desde dónde, por qué servidor; nunca la contraseña) con un botón para probarlos, de dónde sale el token de acceso y cómo cambiarlo, y los límites. La configuración se cambia con variables de entorno; Ajustes la muestra.
- Tema claro, oscuro o el del sistema (en Ajustes, o con la tecla `t`).
- Atajos de teclado: `/` buscar, `g i` inicio, `g c` cuentas, `g q` este equipo, `g v` actividad, `g a` ajustes, `n` nuevo proyecto, `r` actualizar, `Esc` cerrar. La lista está en Ajustes.
- Se adapta al móvil (el menú se abre con el botón de arriba).
- Sin dependencias ni compilación: módulos de JavaScript servidos tal cual, con una política de seguridad de contenido que solo permite código propio.

## Puesta al día automática

Cada minuto (`MINIGIT_RECONCILE_SECONDS`), sin que haga falta pulsar nada, Minigit:

1. **Reintenta los cambios pendientes** cuando les toca, con espera creciente: 1, 2, 5, 15 y 30 minutos, y después cada hora. Solo en las plataformas que fallaron. Las divergencias no se reintentan: necesitan una decisión.
2. **Replica lo que llegó sin replicarse** (push con el servidor parado, aviso del hook perdido).
3. Cada 10 minutos (`MINIGIT_POLL_MINUTES`; 0 lo desactiva) **consulta las plataformas** con `git ls-remote` por si alguna cambió sin avisar (webhook sin configurar o perdido). Lo que encuentra lo trata igual que un webhook: avance limpio, se adopta y replica; otra historia, divergencia.

Si una plataforma rechaza un envío porque alguien hizo push en ella mientras Minigit replicaba, la rama queda en divergencia hasta la siguiente consulta, que ve que la plataforma solo iba por delante y lo adopta. Una divergencia de verdad se vuelve a mirar solo cuando esa plataforma cambia.

Una vuelta nunca se solapa con la siguiente, y un fallo en un espejo o en una plataforma no impide los demás.

## Resolver divergencias

Una rama en divergencia tiene el botón **Resolver divergencia**. Minigit consulta en ese momento dónde está la rama en Minigit y en cada plataforma, y muestra las opciones: quedarse con la versión de Minigit o con la de una plataforma. De cada opción dice **qué commits se perderían y dónde** (mensaje, autor y commit; los 50 más recientes y el total). Hay que marcar que se entiende antes de resolver.

Al resolver, la versión elegida pasa a estar en Minigit y en todas las plataformas:

- La vista previa da un código de confirmación con la posición de la rama en cada sitio. Si algo cambió desde entonces (un push en Minigit o en una plataforma), no se toca nada y hay que volver a revisarlo.
- En las plataformas la rama se sustituye con `--force-with-lease` y el commit esperado: si alguien hace push justo entonces, se rechaza y no se pierde.
- Si una plataforma no responde, la rama queda pendiente y el reintento usa el mismo commit esperado.
- Si se elige la versión de una plataforma, la rama de Minigit retrocede o cambia de historia. Quien tenga un clon con la versión descartada verá su push rechazado: `git fetch` y `git reset --hard minigit/<rama>` (o rehacer sus cambios encima).

## Borrar ramas y etiquetas

Un push que borra una rama o etiqueta en Minigit se rechaza, y un borrado hecho en una plataforma no se replica. Borrar es una acción explícita: **Borrar rama** en cada rama y **Borrar etiqueta** en la página del espejo.

1. Minigit consulta dónde está (Minigit y cada plataforma, con su commit) y lo muestra. Hay que escribir el nombre para confirmar.
2. Se borra en cada plataforma con `--force-with-lease`: solo si sigue en el commit mostrado. Un push hecho mientras tanto no se pierde.
3. Solo si todas las plataformas la borraron (o ya no la tenían), se borra de Minigit junto con su estado. Si alguna falla, Minigit la conserva y basta con repetir el borrado.

La rama por defecto no se puede borrar.

## Primera migración

Sirve para empezar con un proyecto que ya vive en una plataforma. Desde la página del espejo eliges la plataforma de origen y Minigit:

1. Trae todas sus ramas y etiquetas a su repositorio local, y adopta su rama por defecto.
2. Envía cada rama y las etiquetas al resto de plataformas, sin forzar.
3. Fija la referencia común de cada rama. Si un destino rechaza una rama porque ya tiene otra historia, esa rama queda en divergencia.

Solo se puede hacer antes de sincronizar ninguna rama del espejo.

## App de escritorio

Minigit también funciona como app de escritorio, sin servidor en internet: cada equipo tiene su Minigit en segundo plano y las plataformas son lo que comparten. Haces push a tu Minigit local y él lo replica en todas; los demás equipos ven el cambio al consultar las plataformas (cada 2 minutos; `MINIGIT_POLL_MINUTES` lo cambia).

### Minigit.exe

Un solo ejecutable con todo dentro (Node, la app, la interfaz y el icono): no hace falta tener Node instalado, solo git.

```bash
npm run exe          # construye dist/Minigit.exe (unos 90 MB)
npm run exe:check    # lo prueba de verdad en carpetas temporales (arranca, sirve la interfaz, doble clic, sale)
dist\Minigit.exe --install
```

- **`Minigit.exe --install`** lo copia a `%LOCALAPPDATA%\Programs\Minigit\Minigit.exe` (sin permisos de administrador), crea los accesos directos (menú Inicio y escritorio), activa el arranque al iniciar sesión y lo abre. Volver a instalar una versión nueva también actualiza: para la que está en marcha, sustituye el archivo y la vuelve a abrir.
- **Doble clic**: se abre sin ventana de consola (se ve un instante y se cierra) y queda en segundo plano con su icono en la bandeja. Si ya estaba abierta, solo abre su ventana.
- `Minigit.exe --uninstall` quita accesos directos y arranque (los datos se quedan); `--version` dice la versión.
- Los archivos que la app lee del disco (la interfaz web, el script del icono) van dentro del ejecutable y se extraen una vez por versión a `%LOCALAPPDATA%\Minigit\app\<versión>`; al cambiar de versión, la carpeta anterior se borra.
- No va firmado: si lo pasas a otro equipo por internet, Windows (SmartScreen) avisa la primera vez ("Más información" → "Ejecutar de todas formas"). En la integración continua se construye y prueba en Windows en cada cambio, y queda para descargar.
- Se construye con las aplicaciones de un solo ejecutable de Node (esbuild junta el código, postject lo inyecta en una copia de `node.exe` y rcedit le pone el icono): son dependencias de desarrollo, no de la app.

Sin el .exe, con Node 24 instalado y desde el proyecto:

```bash
npm run desktop:install   # accesos directos (menú Inicio y escritorio) y arranque al iniciar sesión (y la abre)
npm run desktop           # la abre (si ya está en marcha, abre su ventana)
npm run desktop:shortcut  # solo un acceso directo en el escritorio (también lo crea desktop:install)
npm run desktop:uninstall # quita los accesos directos y el arranque, y la para (los datos se quedan)
```

- **En segundo plano**: arranca al iniciar sesión sin ventana. En Windows, con un icono en la bandeja: clic para abrir, y en su menú "Poner al día ahora" y "Salir". Los problemas (un push que no se pudo replicar, una divergencia) salen como aviso junto al icono, una sola vez aunque el reintento siga fallando. En macOS y Linux no hay icono: se maneja desde su página (Ajustes → App de escritorio).
- **En su propia ventana**: se abre como un programa, en una ventana de aplicación sin pestañas ni barra de direcciones y con su icono en la barra de tareas (con el motor de Edge, que trae Windows, o de Chrome, y un perfil aparte que no se mezcla con tu navegador). Si el equipo no tiene ninguno de los dos, se abre en el navegador.
- **Se abre ya con la sesión iniciada**: la app abre el navegador con un código de un solo uso que caduca en 2 minutos; no hace falta pegar el token. La sesión dura 30 días; si se cierra (o la app se reinicia), basta con volver a abrirla desde el menú Inicio o el icono.
- **Una sola por equipo**: abrirla otra vez solo abre la ventana de la que ya está en marcha (se comprueba con su token: un archivo viejo que apunte a otro programa no engaña). Si se abre dos veces a la vez, la segunda espera a la primera y se va sin error. Usa el puerto de la vez anterior si está libre (si no, el primero libre desde el 7171); los hooks se reescriben al arrancar con el puerto de ese momento. Tras un cierre brusco vuelve a arrancar sin más.
- **Cuentas desde la interfaz** (Cuentas → *+ Añadir cuenta* → el servicio): la ventana explica cómo crear el token, paso a paso, y abre su página en tu navegador de siempre (donde tienes la sesión iniciada); en GitLab ya viene con el nombre y los permisos puestos, en GitHub dice qué casillas marcar (token clásico: `repo` y `workflow`). La segunda cuenta de un mismo servicio pide un nombre (por ejemplo "trabajo"). Un servidor de empresa se indica en *Otro servidor*. Al guardar se comprueba la cuenta con el servicio y se aplica al momento, sin reiniciar. *Cambiar token* cuando caduque; *Quitar* no deja quitar una cuenta que usan tus proyectos. Los tokens nunca vuelven a la interfaz (un campo de token vacío deja el que había) ni aparecen en el registro.
- **Credenciales cifradas en el equipo** (AES-256-GCM en `secrets/credentials.enc`). La clave la guarda el sistema: en Windows con DPAPI (solo tu usuario de Windows la puede descifrar), en macOS en el Llavero y en Linux en el llavero del escritorio (Secret Service, con `secret-tool`). Si no hay ninguno, en un archivo legible solo por tu usuario, y Cuentas lo dice. Si lo guardado no se puede leer (otra clave, archivo dañado; al arrancar se reintenta por si el almacén del sistema tarda), Minigit arranca igual con lo que haya en el entorno, y Cuentas lo dice y no deja guardar encima (se perderían): o se vuelve a abrir la app para reintentarlo, o se pulsa "Empezar de nuevo". Tampoco deja cambiar el servidor de una cuenta si sus espejos dejarían de funcionar.
- **Mientras está cerrada no replica**: un push a su repositorio local entra igual y, al volver a abrirla, se replica solo (igual que tras una parada del servidor).
- **Datos** en `%LOCALAPPDATA%\Minigit` (Windows), `~/Library/Application Support/Minigit` (macOS) o `~/.local/share/minigit` (Linux); `MINIGIT_DATA_DIR` o `--data-dir=<carpeta>` la cambian (el arranque al iniciar sesión guarda la carpeta elegida y se rehace en cada arranque, por si Node o el proyecto se han movido). El registro está en `minigit.log` dentro de esa carpeta (como mucho 2 archivos de 5 MB). Si no puede arrancar sin consola, lo dice en una ventana.
- Con el .exe solo necesita git instalado; sin él, Node 24 y git.

El mismo código sigue sirviendo para un servidor (Render): las cuentas salen entonces de las variables de entorno y no se configuran desde la interfaz.

## Despliegue en Render

El repositorio trae un [Dockerfile](Dockerfile) y un Blueprint ([render.yaml](render.yaml)):

1. Sube el repositorio a GitHub y, en Render, crea un **Blueprint** apuntando a él.
2. Render pide las credenciales de las plataformas (`GITHUB_TOKEN`, `GITLAB_TOKEN`...) y genera solo `MINIGIT_API_TOKEN`: cópialo del panel, es la contraseña para la web y para hacer push.
3. El servicio usa un plan de pago (los discos persistentes lo exigen) con un disco de 10 GB en `/var/data`. Render hace una instantánea diaria del disco y la guarda 7 días.

La imagen ejecuta Minigit como usuario sin privilegios, escucha en el `PORT` que da Render y para de forma ordenada con el `SIGTERM` de cada despliegue. Con un disco, Render no puede tener dos instancias ni desplegar sin cortes: cada despliegue deja el servicio unos segundos sin responder. Lo que llegue en ese hueco se replica al volver (puesta al día al arrancar).

Para probar la imagen en local:

```bash
docker build -t minigit .
docker run -p 8080:10000 -v minigit-datos:/var/data -e MINIGIT_API_TOKEN=<32 caracteres o más> minigit
```

## Cambios hechos directamente en una plataforma

Si alguien hace push directamente a GitHub, GitLab o Forgejo, la plataforma avisa a Minigit con un webhook y Minigit:

1. Trae esa rama a una zona aparte de su repositorio (`refs/minigit/...`, invisible al clonar).
2. Si es un avance limpio sobre la suya, la adopta y la replica en las demás plataformas.
3. Si la plataforma tiene otra historia, lo marca como divergencia sin sobrescribir nada. Si la plataforma va por detrás, le envía lo de Minigit.

Cuando Minigit replica, las plataformas avisan del commit que ya es la referencia común y se ignora: no hay bucles. La dirección y el secreto de cada webhook están en la página del espejo (y en `GET /api/mirrors/:name/webhooks`). Cada conector verifica la firma de su plataforma: HMAC en `X-Hub-Signature-256` (GitHub), token en `X-Gitlab-Token` (GitLab), HMAC en `X-Forgejo-Signature` (Forgejo). No hay bloqueo por dirección, porque las plataformas envían desde direcciones compartidas; en su lugar se limita la memoria de los avisos que se están leyendo a la vez.

## Alta automática

Con los tokens de las plataformas, Minigit puede crear el espejo desde cero: crea el repositorio en cada plataforma por su API (si ya existe, lo reutiliza), registra el espejo y configura los webhooks. Si una plataforma falla, no registra nada y dice qué se creó ya; al repetir se reutiliza. En un espejo existente, el botón **Configurarlos automáticamente** crea o actualiza los webhooks (sin duplicarlos).

Permisos que necesita cada token para esto, además de escribir en los repositorios:

| Plataforma | Permisos |
| --- | --- |
| GitHub | Crear repositorios y administrar sus webhooks ("Administration" y "Webhooks" en un token de grano fino, o `repo` y `admin:repo_hook` en uno clásico) |
| GitLab | `api` |
| Forgejo | `write:repository` (y `write:organization` para crear en una organización) |

La raíz de cada API se puede cambiar con `GITHUB_API_URL`, `GITLAB_API_URL` y `FORGEJO_API_URL` (GitHub Enterprise, instancias propias). Los webhooks necesitan que Minigit tenga dirección pública (`MINIGIT_PUBLIC_URL`).

## Gestión de espejos

- **Plataformas:** añadir, quitar o cambiar la dirección de una. Al guardar, Minigit reenvía todas las ramas a las plataformas que queden (las nuevas reciben todo) y ajusta los webhooks.
- **Renombrar:** mueve el repositorio, el estado, los secretos y los hooks, y pasa los webhooks a la dirección nueva. La dirección para hacer push cambia (`git remote set-url minigit <nueva>`).
- **Borrar:** pide escribir el nombre. Borra de Minigit el repositorio local, el estado y los secretos, y quita los webhooks. Los repositorios de las plataformas no se tocan.

## Avisos por correo

Cuando un cambio queda pendiente o en divergencia, o falla algo que hay que saber (por ejemplo, traer un cambio de una plataforma), Minigit avisa por consola y, si está configurado, por correo. Se configura con `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` y `MINIGIT_NOTIFY_EMAIL` (ver `.env.example`). Con Gmail, usa una contraseña de aplicación.

- El correo va siempre cifrado (STARTTLS o TLS, verificando el certificado); sin cifrar solo hacia un servidor del propio equipo.
- Se envía en segundo plano: un push no espera al servidor de correo.
- El mismo aviso no se repite en 24 horas, y hay un máximo de 30 correos por hora (al pasarse se envía uno solo avisando).
- **Probar avisos**, en la interfaz (o `POST /api/notifications/test`), manda un correo de prueba y dice si falla.

## Push por HTTPS

Además del push a la carpeta local, Minigit sirve cada espejo con el protocolo HTTP de git en `/git/<espejo>.git`. Es lo que se usa desplegado (por ejemplo, en Render):

```bash
git remote add minigit https://<servicio>.onrender.com/git/<espejo>.git
git push minigit main      # usuario: cualquiera; contraseña: el token de acceso
```

Con `MINIGIT_PUBLIC_URL` (o `RENDER_EXTERNAL_URL`, que Render define solo) la interfaz muestra esa dirección. Solo se expone el protocolo de git (nada de archivos del repositorio), el push pasa por los mismos hooks que el local, y `MINIGIT_MAX_PUSH_MB` limita su tamaño (1024 por defecto).

## Git LFS

Minigit es también un servidor Git LFS: un `git push` por HTTPS sube los archivos grandes a Minigit (con el mismo usuario y token que el push) y un clon los descarga. Se guardan dentro del repositorio del espejo, en `lfs/objects`, como los guarda git-lfs.

- Al replicar una rama, Minigit sube primero sus archivos de Git LFS a cada plataforma (`git lfs push`, con las credenciales del conector) y después los commits. Si la subida falla, no se envían los commits: quedarían apuntando a archivos que la plataforma no tiene.
- La primera migración y los cambios traídos de una plataforma traen también sus archivos (`git lfs fetch --all`).
- Un commit que apunta a un archivo que nunca llegó a Minigit se replica igual (como lo tiene Minigit), sin bloquear el resto.
- Necesita `git-lfs` en el servidor (la imagen de Docker lo trae). Sin él, Minigit avisa al arrancar y no replica a medias un repositorio que ya tiene archivos de Git LFS.
- El tamaño máximo de cada archivo es el de un push (`MINIGIT_MAX_PUSH_MB`). No se ofrecen los bloqueos de archivos de Git LFS.

## Registro y salud

- **Registro estructurado.** Una línea por evento: en JSON en producción (la imagen de Docker, para el panel de Render) y en texto en local. `MINIGIT_LOG_FORMAT` (`json` o `text`) y `MINIGIT_LOG_LEVEL` (`debug`, `info`, `warn`, `error`; `info` por defecto) lo cambian. Cada línea lleva `time`, `level`, `msg` y, según el evento (`event`), sus datos: peticiones HTTP (método, ruta sin la consulta, estado, milisegundos, cliente), cambios pendientes y divergencias, incidencias, la puesta al día y errores internos con su traza. Los tokens nunca aparecen, y un dato que llega de fuera no puede partir la línea.
- **`/healthz`** responde `ok` solo si Minigit puede escribir en su carpeta de datos (escribe, lee y borra un archivo pequeño; el resultado se guarda 5 segundos). Con el disco lleno, de solo lectura o desmontado responde 503, y Render (`healthCheckPath`) y Docker (`HEALTHCHECK`) lo detectan. Las comprobaciones de salud solo se registran en el nivel `debug`.

## Datos

Todo vive en la carpeta de datos (`MINIGIT_DATA_DIR`, `/var/data` en Render):

- `minigit.db`: espejos, estado de cada rama y registro de actividad, en SQLite (`node:sqlite`, sin dependencias). Diario WAL y escritura completa en disco en cada cambio. Cada fila guarda la instantánea del dominio, que la valida al leerla: una fila dañada da un error que dice cuál.
- `repos/`: un repositorio bare por espejo, con sus archivos de Git LFS.
- `secrets/`: token de acceso (si no viene de `MINIGIT_API_TOKEN`), token del hook y secretos de los webhooks. Van aparte de la base para que la copia sin secretos no los lleve.

**Paso desde JSON.** Las versiones anteriores guardaban el estado en `mirrors.json` y `sync-records.json`. El primer arranque con SQLite lo pasa todo a `minigit.db` de una vez (se valida antes de escribir nada) y deja los JSON como `*.json.migrado`, intactos. Si se para a medias, el siguiente arranque lo rehace. `MINIGIT_STORAGE=json` sigue usando los JSON (lo guardado en SQLite no vuelve a ellos).

## Copias de seguridad

```bash
npm run backup -- <carpeta destino> [--sin-secretos]   # se puede hacer con Minigit en marcha
npm run restore -- <carpeta de la copia>              # sobre una carpeta de datos vacía y con Minigit parado
```

La copia guarda el estado (la base de datos con `VACUUM INTO`, que da una copia coherente aunque Minigit esté escribiendo), los secretos (salvo con `--sin-secretos`) y cada repositorio como `git bundle` con todas sus ramas y etiquetas. Al arrancar tras restaurar, Minigit vuelve a escribir los hooks con la dirección del servidor de ese momento. En Render, el disco persistente tiene además las instantáneas diarias de Render.

## Acceso y seguridad

- **Token de acceso.** Toda la API exige el token de la instalación, como `Authorization: Bearer <token>`. Si no defines `MINIGIT_API_TOKEN`, Minigit genera uno y lo guarda en `data/secrets/api-token`, y al arrancar dice dónde está. Expuesto a la red (`MINIGIT_HOST` distinto de localhost), Minigit no arranca sin `MINIGIT_API_TOKEN`.
- **Interfaz web.** Pide el token una vez y da una cookie de sesión firmada (HMAC), de 12 horas, `HttpOnly` y `SameSite=Strict`. Cambiar el token cierra todas las sesiones. Hay un límite de intentos fallidos por dirección: detrás del proxy de un despliegue (Render) activa `MINIGIT_TRUST_PROXY=1` para que cuente la dirección real del cliente y nadie pueda bloquearte desde fuera.
- **Hook.** Usa su propio token (`data/secrets/hook-token`), que solo sirve para avisar de un push. Lo lee de un archivo en cada push: no está escrito en el hook ni aparece en la línea de comandos.
- **Hosts permitidos.** Solo se atienden peticiones dirigidas a localhost, al host de `MINIGIT_URL`, al de `RENDER_EXTERNAL_HOSTNAME` y a los de `MINIGIT_ALLOWED_HOSTS`. Esto frena el DNS rebinding: una web que apunta su dominio a tu equipo no puede usar Minigit.
- **Remotos.** Cada conector solo acepta direcciones de su plataforma (HTTPS o SSH de su host), y git solo puede usar https y ssh. Las rutas locales y otros transportes están prohibidos.
- **Historia.** El repositorio de Minigit rechaza push forzados y borrados de ramas, igual que Minigit nunca fuerza nada en las plataformas. Solo se replican commits que están en el repositorio de Minigit.
- **Mensajes de las plataformas.** Se guardan y se muestran como texto plano: una plataforma no puede colar secuencias de escape en tu terminal.
- `GET /healthz` responde `ok` sin autenticación, para las comprobaciones de salud del despliegue.

## Conectores

| Conector | Credenciales | Host al que se envía el token |
| --- | --- | --- |
| GitHub | `GITHUB_TOKEN` (y `GITHUB_URL` si es GitHub Enterprise Server) | github.com o el de `GITHUB_URL` |
| GitLab | `GITLAB_TOKEN` (y `GITLAB_URL` si es una instancia propia) | gitlab.com o el de `GITLAB_URL` |
| Forgejo | `FORGEJO_USER` y `FORGEJO_TOKEN` (y `FORGEJO_URL`) | codeberg.org o el de `FORGEJO_URL` |

Las credenciales viven en el servidor como variables de entorno (en Render, como variables secretas del servicio). Cada conector solo envía su token por HTTPS a su propio host. El token viaja a git como cabecera en variables de entorno: no aparece en la línea de comandos, en las URL ni en los datos guardados. Minigit rechaza las direcciones de repositorio que llevan credenciales.

### Varias cuentas de una plataforma

Cada cuenta más se define con las mismas variables terminadas en `_<NOMBRE>` (una palabra en mayúsculas o números). Por ejemplo, una segunda cuenta de GitHub y un GitLab de la empresa:

```bash
GITHUB_TOKEN=...                                  # cuenta personal: conector "github"
GITHUB_TOKEN_TRABAJO=...                          # conector "github-trabajo", "GitHub (trabajo)"
GITLAB_TOKEN_EMPRESA=...                          # conector "gitlab-empresa"
GITLAB_URL_EMPRESA=https://gitlab.empresa.com
```

Una cuenta existe si tiene su `_TOKEN_` o su `_URL_` (en Forgejo también `_USER_`). Las demás variables (`_API_URL_`...) siguen la misma regla. Cada espejo elige el conector de cada plataforma, así un mismo proyecto puede ir a la cuenta personal y a la del trabajo. Cada cuenta envía su token solo a su host.

Para añadir una plataforma:

1. Crea un archivo en [src/infrastructure/out/connectors/](src/infrastructure/out/connectors/) que devuelva un `PlatformConnector`. Si se autentica con usuario y token, basta con un `TokenConnector`; mira [forgejo.ts](src/infrastructure/out/connectors/forgejo.ts).
2. Añádelo a `builtInConnectors` en [connector-registry.ts](src/infrastructure/out/connectors/connector-registry.ts).

Nada más cambia: ni el dominio, ni los casos de uso, ni la API, ni la interfaz.

## Puesta en marcha

Requisitos: Node 24 o superior, y git (con `curl` y `sh`, que Git for Windows ya incluye).

```bash
npm install
cp .env.example .env      # rellena las credenciales de los conectores que uses
npm start                 # http://127.0.0.1:4000; al arrancar indica dónde está el token de acceso
```

Node ejecuta TypeScript directamente, sin compilar. `tsc` solo se usa para comprobar los tipos.

## Scripts

```bash
npm start          # arranca el servidor y la interfaz web
npm run typecheck  # comprueba los tipos
npm test           # dominio, casos de uso, reglas de arquitectura y prueba completa con git real
npm run check      # las dos cosas
npm run ataques    # pruebas de ataque contra un Minigit real (ver agent.md)
npm run smoke      # construye la imagen de Docker y la prueba como en Render (necesita Docker)
npm run ui         # recorre la interfaz en Chrome o Edge sin ventana y guarda capturas
npm run test:real  # contra las plataformas de verdad (opcional, ver abajo)
```

Los tests, las pruebas de ataque y sus resultados esperados están en [agent.md](agent.md).

Las pruebas contra las plataformas de verdad usan un repositorio de pruebas de cada una, que debe existir y no usarse para nada más: `MINIGIT_REAL_GITHUB_REPO=https://github.com/<tú>/minigit-pruebas.git` (o `MINIGIT_REAL_<CONECTOR>_REPO` para otras cuentas) junto con las credenciales de siempre. Comprueban con la plataforma real el token, crear ramas, que un envío que no es un avance cuente como divergencia, `--force-with-lease`, traer ramas, etiquetas, Git LFS, la API (repositorio existente y webhooks) y borrar con lease. Crean todo con nombres `minigit-prueba-...` y lo borran al terminar.

La integración continua ([.github/workflows/ci.yml](.github/workflows/ci.yml)) ejecuta `npm run check` en Linux y Windows y la prueba de humo de la imagen en cada push a `main` y en cada pull request. Cada semana (y a mano) ejecuta además los scripts de ataque que comprueban sus propias invariantes.

## Arquitectura hexagonal

```text
src/
  domain/                  Reglas de negocio puras: espejo, estado de sincronización, valores validados
  application/
    ports/in/              Lo que Minigit ofrece (casos de uso y datos planos de entrada y salida)
    ports/out/             Lo que Minigit necesita (git, conectores, persistencia, avisos, reloj)
    use-cases/             Implementación de los casos de uso
  infrastructure/
    in/http/               Adaptador de entrada: API JSON, git y Git LFS por HTTP, webhooks, receptor del hook e interfaz
    in/scheduler/          Adaptador de entrada: la puesta al día periódica
    out/connectors/        Un conector por plataforma, más el registro que los reúne
    out/git/               Operaciones git con las plataformas y repositorios locales
    out/sqlite/            Persistencia en SQLite (por defecto) y paso desde los JSON
    out/persistence/       Persistencia en JSON (la de antes, con MINIGIT_STORAGE=json) y secretos de los webhooks
    out/notify/, out/clock/
    config/                Configuración, registro, salud, bloqueo de la carpeta de datos
  bootstrap.ts             Raíz de composición: el único sitio que une casos de uso, conectores y adaptadores
  main.ts                  Arranque
web/                       Interfaz: index.html, styles.css y módulos en js/ (views/ tiene una página por archivo)
```

Las reglas se comprueban en [test/architecture.test.ts](test/architecture.test.ts) y fallan el test si se rompen:

- El dominio no depende de nada más, ni siquiera de módulos de Node.
- La aplicación solo depende del dominio y de sus puertos, sin entrada y salida.
- Los adaptadores de entrada solo conocen `ports/in`. Los de salida, el dominio y `ports/out`.
- Ningún adaptador usa otro.
- Solo la raíz de composición conoce los casos de uso concretos.
- Solo los conectores nombran plataformas concretas.

## API

| Método | Ruta | Uso |
| --- | --- | --- |
| GET | `/healthz` | Comprobación de salud, sin autenticación |
| GET, POST, DELETE | `/api/session` | Ver, iniciar (`{ token }`) o cerrar la sesión de la interfaz |
| GET | `/api/info` | Versión, si Minigit se ejecuta en este equipo, dirección pública y almacenamiento |
| GET, POST | `/api/setup/accounts` (POST `/remove` para quitar) | Solo en la app de escritorio: las cuentas de cada plataforma (`{ family, account, values }`; los tokens nunca se devuelven) |
| GET, POST | `/api/desktop`, `/api/desktop/{autostart\|open\|quit}` | Solo en la app de escritorio: arranque al iniciar sesión (`{ enabled }`), abrir la ventana y salir |
| POST | `/api/accounts/:platform/adopt-batch` | Convierte muchos en segundo plano: `{ repos: [{ remote, fullName, name, private, description? }], targets: [{ platform, owner? }] }` (202) |
| GET, POST | `/api/adopt-batch`, `/api/adopt-batch/cancel` | La conversión en marcha o la última (o null), y cancelarla |
| GET, POST | `/api/projects` (?refresh=1), `/api/projects/change`, `/api/projects/hide` `{ remotes, hidden }` | Inicio: tus proyectos (Minigit, cada cuenta, compartidos); cambiar `{ mirror }` o `{ platform, remote }` con `{ archived?, private? }` |
| POST | `/api/local/{pick-folder\|open-folder\|preview-folder\|link-folder}` | Solo en local: elegir carpeta con la ventana del sistema, abrirla, ver qué pasaría y conectarla a un proyecto `{ path, mirror, message? }` |
| GET | `/api/settings` | Detalles de la instalación para Ajustes (sin contraseñas ni tokens) |
| POST | `/api/reconcile` | Pone al día ahora, consultando también las plataformas (si ya hay una vuelta en marcha, espera a esa); devuelve la vuelta |
| GET | `/api/overview` | Resumen para el panel: estados, lo que necesita atención, últimos movimientos, última puesta al día |
| GET | `/api/mirrors/:name/refs` | Ramas y etiquetas del repositorio de Minigit, con la rama por defecto |
| GET | `/api/mirrors/:name/log?ref=&path=&skip=` | Historia (30 commits por página; `ref` rama, etiqueta o commit) |
| GET | `/api/mirrors/:name/commit?sha=` | Un commit: datos, archivos cambiados y diferencias |
| GET | `/api/mirrors/:name/tree?ref=&path=` | Una carpeta, con su README |
| GET | `/api/mirrors/:name/file?ref=&path=` | Un archivo (texto hasta 1 MB, binario o de Git LFS) |
| GET | `/api/mirrors/:name/raw?ref=&path=` | Descarga un archivo tal cual (los de Git LFS, con su contenido) |
| GET, PUT | `/api/mirrors/:name/settings` | Ajustes del repositorio en cada plataforma; PUT los cambia en todas: `{ name?, description?, private?, archived?, defaultBranch? }` |
| GET, POST | `/api/mirrors/:name/collaborators` | Personas con acceso en cada plataforma; POST invita: `{ permission: "read" \| "write" \| "admin", people: [{ platform, login }] }` |
| POST | `/api/mirrors/:name/remove-collaborator` | Quita el acceso: `{ platform, login }` |
| POST | `/api/mirrors/:name/cancel-invitation` | Cancela una invitación: `{ platform, id }` |
| GET, POST | `/api/mirrors/:name/issues?state=open\|closed` | Issues de cada plataforma; POST crea una: `{ platform, title, body? }` |
| POST | `/api/mirrors/:name/issue-state` | Cierra o reabre: `{ platform, number, state: "open" \| "closed" }` |
| GET | `/api/mirrors/:name/pulls?state=open\|closed` | Pull requests (merge requests) de cada plataforma |
| GET | `/api/activity?mirror=&kind=&before=&limit=` | Actividad (50 por página; `kind`: replication, mirror, sync, ref, people, issue o incident; `before`: el `next` de la página anterior) |
| GET | `/api/local/projects` (?espera=ms) | Solo en local: estado de la búsqueda y proyectos de este equipo con lo que apunta cada remoto; con `espera`, si está buscando, responde al acabar (como mucho ese tiempo, hasta 10 s) |
| POST | `/api/local/clone` | Solo en local: clona un espejo: `{ mirror, parent, folder? }` |
| GET, POST | `/api/local/work-folder` | Solo en local: la carpeta de trabajo `{ path, home }`; POST `{ path }` la cambia (y vuelve a buscar los proyectos en ella) |
| POST | `/api/local/download` | Solo en local: descarga en la carpeta de trabajo `{ mirror }` o `{ platform, remote }` (directo del servicio), con `name?` |
| POST | `/api/local/connect` | Solo en local: conecta un proyecto encontrado a un espejo: `{ path, mirror, mode: "origin" \| "add" }` |
| GET | `/api/local/identity` | Solo en local: tu firma en los commits: `{ name, email }` (la identidad global de git) |
| POST | `/api/local/identity` | Solo en local: la cambia: `{ name, email }` |
| POST | `/api/local/project/{status\|discard\|ignore\|pull\|publish}` | Solo en local, sobre un proyecto encontrado: `{ path }`, más `file?` (discard), `files` (ignore) o `message` (publish) |
| POST | `/api/local/scan` | Solo en local: empieza a buscar proyectos en el disco |
| GET | `/api/accounts` | Cada conector con su cuenta (o el error de su token) |
| GET | `/api/accounts/:plataforma/repositories` | Repositorios de la cuenta y el espejo que ya usa cada uno |
| POST | `/api/accounts/:plataforma/adopt` | Convierte en espejo un repositorio que ya existe: `{ remote, name, private, description?, targets: [{ platform, owner? }] }` |
| GET | `/api/connectors` | Conectores disponibles y si tienen credenciales |
| GET | `/api/mirrors` | Lista los espejos con el estado de cada rama |
| POST | `/api/mirrors` | Crea un espejo: `{ name, targets: [{ platform, remote }] }`, o creando los repositorios: `{ name, create: { private, description?, platforms: [{ platform, owner? }] } }` |
| GET | `/api/mirrors/:name` | Detalle de un espejo |
| POST | `/api/mirrors/:name/migrate` | Primera migración: `{ source }` |
| POST | `/api/mirrors/:name/push` | Replica una rama: `{ branch, commit }`. Se envía la punta actual de la rama en Minigit, así un aviso que llega tarde no hace retroceder nada |
| POST | `/api/mirrors/:name/retry` | Reintenta el cambio pendiente de una rama: `{ branch }` |
| POST | `/api/mirrors/:name/resolution` | Vista previa de una divergencia: `{ branch }`. Devuelve dónde está la rama en cada sitio, las opciones con los commits que se perderían y `confirm`. No cambia nada |
| POST | `/api/mirrors/:name/resolve` | Resuelve: `{ branch, keep: "minigit" \| "<plataforma>", confirm }`. 409 si algo cambió desde la vista previa |
| POST | `/api/mirrors/:name/delete-preview` | Dónde está una rama o etiqueta antes de borrarla: `{ kind: "branch" \| "tag", name }`. Devuelve `places` y `confirm`. No cambia nada |
| POST | `/api/mirrors/:name/delete-ref` | La borra en todas partes: `{ kind, name, confirm }`. `deleted` dice si se borró de Minigit y `note` por qué no |
| POST | `/api/mirrors/:name/tags` | Reenvía todas las etiquetas a todas las plataformas |
| GET | `/api/mirrors/:name/webhooks` | Dirección y secreto del webhook de cada plataforma |
| POST | `/api/mirrors/:name/webhooks` | Crea o actualiza los webhooks en las plataformas por su API |
| POST | `/webhooks/:name/:platform` | Aviso de una plataforma (sin token: lo autentica su firma) |
| PUT | `/api/mirrors/:name` | Cambia las plataformas: `{ targets: [{ platform, remote }] }` |
| POST | `/api/mirrors/:name/rename` | Renombra: `{ name }` |
| DELETE | `/api/mirrors/:name` | Borra: `{ confirm: "<nombre>" }` |
| POST | `/api/mirrors/:name/sync` | Replica las ramas que tienen en Minigit commits sin replicar |
| POST | `/api/mirrors/:name/receive` | Lo llama el hook `post-receive`, con el token del hook (texto plano) |

Todo lo que hay bajo `/api`, salvo `/api/session` y el receptor del hook, exige el token de acceso o una sesión.

## Estado

Hecho: push replicado en todas las plataformas con conectores independientes, primera migración, despliegue en Render (push por HTTPS, disco persistente), sincronización en los dos sentidos con webhooks, alta automática por API, gestión de espejos, avisos por correo, reintentos y puesta al día periódica, resolución de divergencias, borrado de ramas y etiquetas, Git LFS, varias cuentas por plataforma, CI, pruebas contra plataformas reales, registro estructurado y salud, y SQLite. El detalle de lo que se prueba y de los ataques está en [agent.md](agent.md).


## Autor

Sergio Bernabé
