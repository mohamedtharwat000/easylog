// EasyLog Kotlin demo — println output appears inline as you type.
// Runs in kotlin-wasm (K2 compiler + WasmGC); a fun main() is required.

fun greet(name: String): String = "hello, $name!"

fun main() {
    val numbers = listOf(3, 5, 7, 11)
    val total = numbers.sum()

    println("numbers = $numbers")
    println("sum = $total")
    println("average = " + total.toDouble() / numbers.size)

    for ((index, number) in numbers.withIndex()) {
        println("numbers[$index] = $number")
    }
    println(greet("Ada"))
}
