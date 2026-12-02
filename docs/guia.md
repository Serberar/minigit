# Guía de uso

Un recorrido por cada pantalla de Minigit y lo que puedes hacer en ella.

## Primeros pasos

1. **Instala Minigit.** Abre `Minigit.exe` una vez: se instala para tu usuario, crea accesos directos en el menú Inicio y en el escritorio, y queda configurado para arrancar al iniciar sesión.
2. **Conecta tus cuentas.** *Cuentas → Añadir cuenta*, elige el servicio y pega su token. Los pasos exactos para cada token están en el documento de tokens de esta misma carpeta.
3. **Elige tu carpeta de trabajo** en *Ajustes* (por ejemplo, `C:\Users\tu-usuario\Proyectos`). Ahí se descargan tus proyectos y ahí busca Minigit los que ya tienes.
4. **Pasa tus proyectos a Minigit.** En *Inicio*, abre la pestaña de tu cuenta, marca los proyectos (o *Marcar todos*) y pulsa *Pasar a Minigit*.
5. **Conecta tus carpetas.** En *Este equipo*, pulsa *Conectar a Minigit* en cada proyecto. A partir de ahí, `git commit` y `git push` como siempre.

La ventana se puede cerrar: Minigit sigue funcionando junto al reloj. Su icono la vuelve a abrir y desde su menú se sale del todo.

## Inicio

El panel de todos tus proyectos, con pestañas:

- **Minigit**: los proyectos que lleva Minigit, con cómo está cada uno en cada cuenta (al día, pendiente, cambios distintos o vacío) y su carpeta en tu ordenador si la tiene.
- **Una por cada cuenta**: los repositorios que aún solo están en esa cuenta.
- **Compartidos contigo**: los de organizaciones o de otras personas a los que tienes acceso. Se pueden ocultar de uno en uno o todos los de un mismo grupo.

Marca uno o varios y elige arriba qué hacer. Solo aparecen las acciones que valen para lo marcado:

| Acción | Qué hace |
| --- | --- |
| Pasar a Minigit | Lo crea en tus otras cuentas con todo su contenido y desde entonces los mantiene iguales |
| Descargar | Lo baja a tu carpeta de trabajo, directamente del servicio |
| Abrir en la web | Abre su página en tu navegador |
| Archivar / Desarchivar | En todas sus cuentas a la vez si es de Minigit |
| Hacer privado / Hacer público | En todas sus cuentas a la vez si es de Minigit |
| Ocultar / Mostrar | Solo en Minigit: deja de salir en la lista, sin cambiar nada en el servicio |
| Borrar | Lo borra de verdad en sus cuentas (y en Minigit). Pide tu clave para borrar |

*Ver archivados* y *Ver ocultos* muestran los que normalmente no salen. *Actualizar* vuelve a preguntar a tus servicios. *+ Nuevo proyecto* crea un proyecto en las cuentas que elijas y, si le das una carpeta, la deja conectada y sube lo que tenga.

## La página de cada proyecto de Minigit

Se abre pulsando su nombre en Inicio. Arriba, *Compartir* copia la dirección pública del proyecto en cada cuenta, y *Sincronizar* aparece si falta copiar algo. Pestañas:

- **Ramas**: el estado de cada rama en cada cuenta. Si algo está pendiente, *Reintentar*. Si hay cambios distintos, *Resolver*: enseña qué tiene cada cuenta y eliges qué versión vale. También se puede borrar una rama en todas partes.
- **Código**, **Commits** y **Etiquetas**: para ver el contenido sin descargarlo.
- **Issues** y **Pull requests**: los de cada cuenta. Las issues se pueden crear, cerrar y reabrir.
- **Personas**: quién tiene acceso en cada cuenta. Se puede invitar y quitar a la vez en todas.
- **Configuración**: nombre, descripción, visibilidad, rama por defecto y archivado, en todas las cuentas a la vez. Desde aquí también se cambian las cuentas del proyecto, se renombra, se borra una etiqueta o se quita el proyecto de Minigit sin tocar sus repositorios en los servicios.

## Este equipo

Los proyectos git de tu ordenador (los de tu carpeta de trabajo) y a dónde hace push cada uno.

- **Conectar a Minigit**: tu `origin` pasa a ser Minigit, y el de antes se guarda como `plataforma`.
- **Conectar una carpeta**: engancha a un proyecto de Minigit una carpeta que aún no usa git. Hace el primer commit y lo sube.
- **Abrir carpeta**: la abre en el Explorador de Windows.

Cada proyecto tiene su página:

- **Su estado en una frase** y el botón de lo que toca hacer (traer lo nuevo, subir lo tuyo, conectar a Minigit...).
- **Cambios**: los archivos cambiados, con lo que ha cambiado en cada uno. Puedes descartar un cambio o ignorar un archivo solo en este ordenador. Escribes un mensaje y *Guardar y subir* hace el commit y el push.
- **Últimos commits**, marcando los que faltan por subir y los que faltan por traer.
- **Ramas**:
  - *Cambiar* de rama. Si tienes cambios sin guardar, te pregunta si te los llevas.
  - *Crear* una rama nueva, que se lleva tus cambios.
  - *Juntar* una rama en la principal, con una vista previa de lo que entra. Si hay choques, puedes dejarlo todo como estaba o dejarlos para resolverlos en tu editor. Mientras queden marcas de choque en algún archivo, Minigit no deja guardarlo y te dice cuáles quedan.
  - *Borrar* una rama, en este ordenador o también en Minigit y tus cuentas.

## Cuentas

Las cuentas conectadas, con su usuario. *+ Añadir cuenta* abre una ventana que explica cómo crear el token y abre su página en tu navegador. Puedes tener varias cuentas del mismo servicio. Si un token caduca, la cuenta sale con un aviso: crea uno nuevo y pulsa *Cambiar token*. *Quitar* desconecta la cuenta.

## Actividad

Todo lo que ha pasado, lo más reciente primero: cada push replicado, conversiones, cambios hechos desde la app, borrados y problemas. Se puede filtrar por proyecto y por tipo.

## Ajustes

- **Carpeta de trabajo**: dónde se descargan y se buscan tus proyectos.
- **Tu firma en los commits**: el nombre y el correo que git pone en cada commit que hagas en este equipo.
- **Clave para borrar**: la que pide *Borrar*. Para cambiarla hace falta la de ahora. Si la olvidas no se puede recuperar.
- **App de escritorio**: arrancar con Windows y salir de Minigit.
- **Puesta al día**: cuándo fue la última vuelta y qué hizo. *Poner al día ahora* la lanza en el momento.
- **Apariencia**: tema claro, oscuro o como el sistema.
- **Atajos de teclado**: la lista completa.

## Avisos

Si un cambio no llega a alguna cuenta, alguna tiene cambios distintos o hay una versión nueva de Minigit, te avisa junto al reloj. Todo queda además en *Actividad*.

## Problemas frecuentes

| Qué ves | Qué hacer |
| --- | --- |
| *Faltan permisos* en una cuenta, o un aviso arriba en Inicio | El aviso dice qué permiso falta y dónde marcarlo en ese servicio |
| Una cuenta con aviso en *Cuentas* o `!` en su pestaña de Inicio | El token ha caducado o le faltan permisos: crea uno nuevo y pulsa *Cambiar token* |
| Un proyecto *pendiente* | Se reintenta solo cada minuto. Si sigue así, mira el motivo en su página o en *Actividad* |
| *Cambios distintos* | Alguien cambió algo directamente en una cuenta. Abre el proyecto y pulsa *Resolver* para elegir qué versión vale |
| `git push` rechazado porque el proyecto está archivado | Desarchívalo en Inicio y vuelve a hacer push |
| *Borrar* dice que al token de GitHub le falta `delete_repo` | Crea un token nuevo con esa casilla marcada y cámbialo en *Cuentas* |
