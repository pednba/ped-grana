package com.pedconsultoria.grana

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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

    @Test
    fun smsSoPassaAvisoDeBancoSemCodigo() {
        assertTrue(SmsFilter.allow("29040", "Itau: Pix recebido no valor de R$ 26,00 de Fulano, CPF XXX.000.000-XX."))
        assertTrue(SmsFilter.allow("290 40", "Itaú Personnalité: Compra aprovada no cartão final 1234"))
        assertFalse(SmsFilter.allow("Maria", "Itau: Pix recebido no valor de R$ 1,00"))
        assertFalse(SmsFilter.allow("+5521999990000", "Itau: Pix recebido no valor de R$ 1,00"))
        assertFalse(SmsFilter.allow("29040", "Oi, tudo bem? Itau: depois te conto"))
        assertFalse(SmsFilter.allow("29040", "Itau: seu código de segurança é 123456. Não compartilhe."))
        assertFalse(SmsFilter.allow(null, null))
    }
}
