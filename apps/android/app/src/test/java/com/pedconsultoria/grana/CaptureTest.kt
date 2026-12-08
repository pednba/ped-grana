package com.pedconsultoria.grana

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CaptureTest {
    private val ulid = Regex("^[0-9A-HJKMNP-TV-Z]{26}$")

    @Test
    fun ulidTemFormatoEOrdenaPelaHora() {
        val a = Ulid.next(1_700_000_000_000)
        val b = Ulid.next(1_700_000_000_001)
        assertTrue(ulid.matches(a))
        assertTrue(ulid.matches(b))
        assertTrue(a < b)
        assertTrue(Ulid.next(1) != Ulid.next(1))
    }

    @Test
    fun itemRespeitaOsLimitesDoServidor() {
        val item = CaptureItem.of("com.exemplo.banco", 1L, " Compra aprovada ", "x".repeat(5000), null, "")!!
        assertEquals("Compra aprovada", item.title)
        assertEquals(4000, item.text.length)
        assertNull(item.bigText)
        assertNull(item.subText)
        assertTrue(ulid.matches(item.id))
    }

    @Test
    fun bigTextIgualAoTextoNaoRepete() {
        val item = CaptureItem.of("com.exemplo.banco", 1L, "T", "Compra de R$ 10,00", "Compra de R$ 10,00", null)!!
        assertNull(item.bigText)
    }

    @Test
    fun semTextoOuPacoteInvalidoNaoVira() {
        assertNull(CaptureItem.of("com.exemplo.banco", 1L, "", " ", null, null))
        assertNull(CaptureItem.of("com/invalido", 1L, "T", "x", null, null))
    }
}
