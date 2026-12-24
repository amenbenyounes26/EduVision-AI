
#include "wokwi-api.h"
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>

typedef struct {
  pin_t vdd;
  pin_t gnd;
  pin_t sck;
  pin_t ws;
  pin_t sd;
  pin_t lr;

  uint32_t bit_index;
  uint32_t sample;
} chip_state_t;

// Surveillance du signal WS
static void on_ws_change(void *user_data, pin_t pin, uint32_t value) {
  chip_state_t *chip = (chip_state_t *)user_data;
  chip->bit_index = 0;
}

// Generation d'un signal I2S de test
static void on_sck_falling(void *user_data, pin_t pin, uint32_t value) {
  chip_state_t *chip = (chip_state_t *)user_data;

  uint32_t output = LOW;

  // L/R = LOW : canal gauche
  // L/R = HIGH : canal droit
  uint32_t selected_channel = pin_read(chip->lr);
  uint32_t current_channel = pin_read(chip->ws);

  if (current_channel == selected_channel) {
    // Delai I2S d'un bit, puis 24 bits de donnees
    if (chip->bit_index >= 1 && chip->bit_index <= 24) {
      uint32_t position = 24 - chip->bit_index;
      output = (chip->sample >> position) & 1;
    }
  }

  pin_write(chip->sd, output);

  chip->bit_index++;

  if (chip->bit_index >= 32) {
    chip->bit_index = 0;
  }
}

void chip_init() {
  chip_state_t *chip = calloc(1, sizeof(chip_state_t));

  if (!chip) {
    printf("INMP441: Memory allocation failed\n");
    return;
  }

  // Initialisation des six broches
  chip->vdd = pin_init("VDD", INPUT);
  chip->gnd = pin_init("GND", INPUT);
  chip->sck = pin_init("SCK", INPUT);
  chip->ws  = pin_init("WS", INPUT);
  chip->sd  = pin_init("SD", OUTPUT);
  chip->lr  = pin_init("L/R", INPUT);

  // Valeur audio numerique de test (24 bits)
  chip->sample = 0x123456;

  const pin_watch_config_t sck_watch = {
    .edge = FALLING,
    .pin_change = on_sck_falling,
    .user_data = chip
  };

  const pin_watch_config_t ws_watch = {
    .edge = BOTH,
    .pin_change = on_ws_change,
    .user_data = chip
  };

  pin_watch(chip->sck, &sck_watch);
  pin_watch(chip->ws, &ws_watch);

  printf("EduVision AI - INMP441 initialized\n");
  printf("Six pins initialized\n");
  printf("I2S test signal ready\n");
}
