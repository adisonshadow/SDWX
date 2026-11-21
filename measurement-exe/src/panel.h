#pragma once

#include <string>

class AndonService;
class BarcodeService;
class CameraService;
class CmmService;
class DeflectionService;
class EndoscopeService;
class TaskService;

void* createPanel(void* instance, TaskService& tasks, EndoscopeService& endoscope, AndonService& andon,
                  CameraService& camera, BarcodeService& barcode, CmmService& cmm, DeflectionService& deflection);
void notifyPanel(bool focusLatest);
void notifyEndoscopeBalloon(const std::string& title, const std::string& text, bool warning);
