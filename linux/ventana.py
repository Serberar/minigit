#!/usr/bin/python3
"""Ventana propia en Linux (GTK 3 y WebKitGTK) para una app que sirve su interfaz en 127.0.0.1: sin navegador.

Como programa la maneja otro proceso (Minigit): lee órdenes por la entrada, una por línea, y escribe las del
menú del icono (open, sync, quit). Si la entrada se cierra, la app ha terminado y la ventana también.
  abrir <url>    enseña la ventana (o la trae delante)
También se puede importar: Ventana(...).abrir(url) y Gtk.main().
"""
import argparse
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit

if os.path.exists("/proc/driver/nvidia/version"):
    # Con el controlador de NVIDIA, WebKitGTK puede dejar la ventana en blanco si pinta con DMA-BUF.
    os.environ.setdefault("WEBKIT_DISABLE_DMABUF_RENDERER", "1")

import gi  # noqa: E402

gi.require_version("Gdk", "3.0")
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gdk, Gio, GLib, Gtk, WebKit2  # noqa: E402


SIN_SESION = "Sesión cerrada"  # título de la página cuando hay que volver a entrar


def origen(url):
    partes = urlsplit(url)
    return partes.scheme, partes.netloc


class Ventana:
    def __init__(self, ident, nombre, perfil, al_cerrar=None, tamano=(1280, 860)):
        # El nombre del programa es el del .desktop: así el escritorio le pone su icono y su nombre.
        GLib.set_prgname(ident)
        GLib.set_application_name(nombre)
        Gtk.Window.set_default_icon_name(ident)
        self.nombre, self.al_cerrar, self.tamano = nombre, al_cerrar, tamano
        self.ventana = self.vista = self.url = None
        self.fallo = False
        perfil = Path(perfil)
        perfil.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.contexto = WebKit2.WebContext.new_with_website_data_manager(WebKit2.WebsiteDataManager(
            base_data_directory=str(perfil / "datos"), base_cache_directory=str(perfil / "cache")))
        self.contexto.get_cookie_manager().set_persistent_storage(
            str(perfil / "cookies.sqlite"), WebKit2.CookiePersistentStorage.SQLITE)
        self.contexto.connect("download-started", self._descarga)

    def abrir(self, url):
        if self.ventana is None:
            self._crear()
            self._cargar(url)
        elif self.fallo or origen(url) != origen(self.url) or self.vista.get_title() == SIN_SESION:
            self._cargar(url)
        self.ventana.present_with_time(Gdk.CURRENT_TIME)

    def cerrar(self):
        if self.vista is not None:
            self.vista.try_close()  # pregunta antes si la página tiene cambios sin guardar

    def _cargar(self, url):
        self.url, self.fallo = url, False
        self.vista.load_uri(url)

    def _crear(self):
        self.ventana = Gtk.Window(title=self.nombre)
        self.ventana.set_default_size(*self.tamano)
        self.vista = WebKit2.WebView(web_context=self.contexto)
        # Mientras carga, el fondo de la ventana del escritorio y no un fogonazo blanco.
        hay, fondo = self.ventana.get_style_context().lookup_color("theme_bg_color")
        if hay:
            self.vista.set_background_color(fondo)
        ajustes = self.vista.get_settings()
        ajustes.set_javascript_can_access_clipboard(True)
        ajustes.set_enable_smooth_scrolling(True)
        self.vista.connect("decide-policy", self._permitir)
        self.vista.connect("create", self._nueva_ventana)
        self.vista.connect("load-failed", self._error)
        self.vista.connect("web-process-terminated", self._error)
        self.vista.connect("close", lambda *_: self.ventana.destroy())
        self.ventana.connect("delete-event", lambda *_: self.cerrar() or True)
        self.ventana.connect("destroy", self._cerrada)
        self.ventana.connect("key-press-event", self._tecla)
        self.ventana.add(self.vista)
        self.ventana.show_all()

    def _cerrada(self, *_):
        self.ventana = self.vista = None
        if self.al_cerrar:
            self.al_cerrar()

    def _error(self, *_):
        self.fallo = True  # la próxima vez que se pida la ventana, se vuelve a cargar
        return False

    def _fuera(self, url):
        """Una página de internet se abre en el navegador de siempre, donde están tus sesiones."""
        if urlsplit(url).scheme in ("http", "https", "mailto"):
            try:
                Gio.AppInfo.launch_default_for_uri(url, None)
            except GLib.Error as e:
                print(e.message, file=sys.stderr)

    def _nueva_ventana(self, _vista, accion):
        self._fuera(accion.get_request().get_uri())

    def _permitir(self, _vista, decision, tipo):
        if tipo != WebKit2.PolicyDecisionType.NAVIGATION_ACTION:
            return False
        accion = decision.get_navigation_action()
        url = accion.get_request().get_uri()
        if urlsplit(url).scheme in ("about", "blob", "data") or origen(url) == origen(self.url):
            return False
        decision.ignore()
        if accion.is_user_gesture():
            self._fuera(url)
        return True

    def _descarga(self, _contexto, descarga):
        descarga.connect("decide-destination", self._donde_guardar)

    def _donde_guardar(self, descarga, sugerido):
        dialogo = Gtk.FileChooserNative.new("Guardar", self.ventana, Gtk.FileChooserAction.SAVE, None, None)
        dialogo.set_do_overwrite_confirmation(True)
        dialogo.set_current_name(os.path.basename(sugerido) or "descarga")
        if dialogo.run() == Gtk.ResponseType.ACCEPT:
            descarga.set_allow_overwrite(True)
            descarga.set_destination(dialogo.get_file().get_uri())
        else:
            descarga.cancel()
        return True

    def _tecla(self, _ventana, tecla):
        ctrl = tecla.state & Gdk.ModifierType.CONTROL_MASK
        nombre = Gdk.keyval_name(tecla.keyval)
        if nombre == "F5" or (ctrl and nombre == "r"):
            self.vista.reload()
        elif ctrl and nombre in ("plus", "equal", "KP_Add"):
            self.vista.set_zoom_level(min(self.vista.get_zoom_level() + .1, 3))
        elif ctrl and nombre in ("minus", "KP_Subtract"):
            self.vista.set_zoom_level(max(self.vista.get_zoom_level() - .1, .5))
        elif ctrl and nombre in ("0", "KP_0"):
            self.vista.set_zoom_level(1)
        elif ctrl and nombre in ("w", "q"):
            self.cerrar()
        else:
            return False
        return True


def icono(ident, nombre, opciones):
    """El icono junto al reloj, con su menú. None si el sistema no tiene la biblioteca."""
    try:
        gi.require_version("AyatanaAppIndicator3", "0.1")
        from gi.repository import AyatanaAppIndicator3 as Indicador
    except (ImportError, ValueError):
        return None
    menu = Gtk.Menu()
    for texto, accion in opciones:
        opcion = Gtk.MenuItem(label=texto)
        opcion.connect("activate", lambda _o, accion=accion: accion())
        menu.append(opcion)
    menu.show_all()
    indicador = Indicador.Indicator.new(ident, ident, Indicador.IndicatorCategory.APPLICATION_STATUS)
    indicador.set_title(nombre)
    indicador.set_menu(menu)
    indicador.set_status(Indicador.IndicatorStatus.ACTIVE)

    def repetir_textos(*_):
        # La extensión de GNOME pide los textos una sola vez y a veces los pierde: el menú sale con las opciones
        # en blanco. Al cambiarlos se los vuelve a mandar.
        for opcion, (texto, _accion) in zip(menu.get_children(), opciones):
            opcion.set_label(texto + " ")
            opcion.set_label(texto)

    try:
        indicador.get_property("dbus-menu-server").get_property("root-node").connect("about-to-show", repetir_textos)
    except (AttributeError, TypeError) as e:
        print(e, file=sys.stderr)
    return indicador


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--id", required=True)
    p.add_argument("--nombre", required=True)
    p.add_argument("--perfil", required=True)
    o = p.parse_args()
    ventana = Ventana(o.id, o.nombre, o.perfil)

    def decir(orden):
        try:
            print(orden, flush=True)
        except BrokenPipeError:
            Gtk.main_quit()

    en_barra = icono(o.id, o.nombre, [("Abrir", lambda: decir("open")), ("Poner al día", lambda: decir("sync")),
                                      ("Salir", lambda: decir("quit"))])

    def ordenes():
        linea = canal.readline().decode()
        if not linea:
            Gtk.main_quit()
            return False
        orden, _, dato = linea.strip().partition(" ")
        if orden == "abrir" and origen(dato)[0] == "http" and urlsplit(dato).hostname == "127.0.0.1":
            ventana.abrir(dato)
        return True

    # Sin búfer: si llegan dos órdenes juntas, la segunda no se queda dentro de Python sin avisar.
    canal = os.fdopen(sys.stdin.fileno(), "rb", buffering=0, closefd=False)

    GLib.io_add_watch(canal.fileno(), GLib.PRIORITY_DEFAULT, GLib.IOCondition.IN | GLib.IOCondition.HUP,
                      lambda _fd, _condicion: ordenes())
    Gtk.main()
    del en_barra


if __name__ == "__main__":
    main()
