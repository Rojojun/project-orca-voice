package demo

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress

fun hello(name: String) = "안녕, $name"

fun serve(): HttpServer = HttpServer.create(InetSocketAddress(0), 0).apply {
    createContext("/") { x -> hello("web").toByteArray().let { x.sendResponseHeaders(200, it.size.toLong()); x.responseBody.write(it) }; x.close() }
    start()
}
