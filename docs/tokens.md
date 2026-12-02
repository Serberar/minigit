# Tokens: cómo conseguirlos paso a paso

Minigit trabaja con tus cuentas a través de un token de acceso personal de cada servicio. El token es como una contraseña con permisos limitados: Minigit lo guarda cifrado en tu equipo y solo lo usa con su propio servicio.

Este documento explica cómo crear el token de GitHub y el de GitLab, qué permisos marcar exactamente y para qué usa Minigit cada uno.

## Resumen

| Servicio | Tipo de token | Permisos obligatorios | Permiso opcional |
| --- | --- | --- | --- |
| GitHub | Token clásico (empieza por `ghp_`) | `repo` y `workflow` | `delete_repo`, solo si quieres borrar repositorios desde Minigit |
| GitLab | Token de acceso personal (empieza por `glpat-`) | `api` y `write_repository` | Ninguno |

No marques nada más: Minigit no necesita ningún otro permiso.

## GitHub

### 1. Abre la página para crear el token

Tienes dos formas:

- **Desde Minigit** (lo más cómodo): *Cuentas → Añadir cuenta → GitHub → Abrir la página del token*. Se abre en tu navegador.
- **A mano**: en GitHub, pulsa tu foto (arriba a la derecha) y entra en *Settings*. En el menú de la izquierda, abajo del todo, *Developer settings*. Después *Personal access tokens → Tokens (classic)*, y arriba *Generate new token → Generate new token (classic)*.

GitHub puede pedirte la contraseña o la verificación en dos pasos antes de seguir.

### 2. Nombre y caducidad

- **Note**: escribe `Minigit`, para reconocerlo después.
- **Expiration**: elige cuándo caduca. Cuando caduque tendrás que crear otro y cambiarlo en Minigit (ver más abajo). GitHub te avisa por correo unos días antes.

### 3. Marca los permisos

En la lista *Select scopes* marca exactamente estas casillas:

| Casilla | Obligatoria | Para qué la usa Minigit |
| --- | --- | --- |
| `repo` | Sí | Leer y subir código de tus repositorios públicos y privados, crear repositorios al pasar un proyecto a Minigit, archivar, cambiar la visibilidad y la descripción, gestionar personas con acceso, e issues y pull requests. Al marcarla se marcan solas sus subcasillas: déjalas todas. |
| `workflow` | Sí | Subir cambios en los archivos de `.github/workflows`. Sin ella, GitHub rechaza cualquier push que toque esos archivos y el cambio se queda sin replicar. |
| `delete_repo` | No | Solo para *Borrar* desde Inicio. Sin ella, Minigit puede hacer todo lo demás; si intentas borrar, te avisa de que falta este permiso y no toca nada. |

Deja todas las demás sin marcar.

### 4. Genera y copia el token

Pulsa *Generate token* (abajo del todo). GitHub enseña el token **una sola vez**: empieza por `ghp_`. Cópialo.

### 5. Ponlo en Minigit

En Minigit, *Cuentas → Añadir cuenta → GitHub*, pega el token y guarda. Minigit comprueba que funciona y muestra el nombre de tu cuenta.

### Repositorios de organizaciones con inicio de sesión de empresa (SSO)

Si perteneces a una organización que usa SAML SSO, el token no puede ver sus repositorios hasta que lo autorizas. En la lista de tus tokens clásicos, pulsa *Configure SSO* junto al token y después *Authorize* en la organización.

### ¿Y los tokens de grano fino (fine-grained)?

Minigit los acepta (empiezan por `github_pat_`), pero recomienda el clásico: un token de grano fino solo ve los repositorios de una cuenta u organización, no todos a la vez, y necesita configurar muchos permisos por separado. Con el clásico, un solo token sirve para tus repositorios, los de tus organizaciones y aquellos en los que colaboras.

## GitLab

### 1. Abre la página para crear el token

- **Desde Minigit** (lo más cómodo): *Cuentas → Añadir cuenta → GitLab → Abrir la página del token*. La página se abre con el nombre (`Minigit`) y los dos permisos ya puestos.
- **A mano**: en GitLab, pulsa tu foto y entra en *Edit profile* (o *Preferences*). En el menú de la izquierda, *Personal access tokens* (en versiones antiguas, *Access tokens*). Pulsa *Add new token*.

### 2. Nombre y caducidad

- **Token name**: `Minigit`.
- **Expiration date**: GitLab obliga a poner una fecha. Elige la más lejana que te deje. Cuando caduque tendrás que crear otro y cambiarlo en Minigit.

### 3. Marca los permisos

En *Select scopes* marca exactamente estas dos casillas:

| Casilla | Para qué la usa Minigit |
| --- | --- |
| `api` | Listar tus proyectos, crearlos al pasar un proyecto a Minigit, archivar, cambiar la visibilidad y la descripción, gestionar miembros, issues y merge requests, y *Borrar*. |
| `write_repository` | Leer y subir el código (git por HTTPS). |

Deja todas las demás sin marcar.

### 4. Crea y copia el token

Pulsa *Create token*. GitLab enseña el token **una sola vez**: empieza por `glpat-`. Cópialo.

### 5. Ponlo en Minigit

En Minigit, *Cuentas → Añadir cuenta → GitLab*, pega el token y guarda.

Si usas una instancia propia de GitLab (no gitlab.com), escribe su dirección en el campo *Servidor*.

### Para borrar proyectos en GitLab

Además del permiso `api`, hace falta ser *Owner* del proyecto. En tus proyectos personales ya lo eres. En gitlab.com el borrado no es inmediato: el proyecto queda marcado y GitLab lo elimina del todo a los 30 días. Hasta entonces puedes recuperarlo desde la web de GitLab.

## Forgejo (Codeberg u otro servidor)

1. En Forgejo, *Configuración → Aplicaciones → Generar nuevo token*, con el nombre `Minigit`.
2. En el acceso a repositorios elige *Todos*.
3. Permisos: lectura y escritura en `repository` e `issue`, y lectura en `user` y `organization`.
4. Pulsa *Generar token* y cópialo (solo se ve esta vez).
5. En Minigit, *Cuentas → Añadir cuenta → Forgejo*, con tu usuario y el token. Si no es Codeberg, escribe la dirección del servidor.

## Minigit comprueba los permisos por ti

Cada vez que abres *Cuentas* o *Inicio*, Minigit mira qué permisos tiene cada token. Si falta alguno, te dice cuál, para qué hace falta y cómo arreglarlo en ese servicio:

- **GitHub** deja añadir permisos a un token clásico que ya existe: marcas la casilla que falta en el token y pulsas *Update token*. El token sigue siendo el mismo y no hay que cambiar nada en Minigit.
- **GitLab** no deja añadir permisos a un token que ya existe: hay que crear uno nuevo con los dos permisos y ponerlo en *Cuentas → Cambiar token*.

Si falta un permiso que necesita todo, la cuenta sale en *Cuentas* como *Faltan permisos* y el aviso aparece también arriba en Inicio. Si solo falta `delete_repo`, se avisa en *Cuentas* y al pulsar *Borrar*, sin pedirte la clave.

Con un token de grano fino de GitHub, o con Forgejo, el servicio no dice qué permisos tiene el token y Minigit no puede comprobarlo.

## Cuando un token caduca o deja de valer

- **Qué notas**: en *Cuentas* la cuenta sale con un aviso, y en Inicio su pestaña muestra `!`. Los push que hagas mientras tanto no se pierden: quedan en Minigit y se replican en cuanto el token vuelve a valer.
- **Qué hacer**: crea un token nuevo siguiendo los pasos de arriba y, en *Cuentas*, pulsa *Cambiar token* en esa cuenta.
- **Si crees que alguien ha visto tu token**: revócalo en el servicio (en la misma página donde lo creaste) y crea otro.

## Dónde se guardan

Los tokens se guardan en tu equipo, cifrados con la protección de datos de Windows: solo tu usuario de Windows puede descifrarlos. Minigit nunca los escribe en tus carpetas de proyectos ni los envía a ningún sitio que no sea su propio servicio.
