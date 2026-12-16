{ config, lib, pkgs, ... }: {
  imports = [  ];
  services.bench = [ { name = "layer-1"; port = 9001; } ];
  environment.etc."bench-layer-1".text = "layer 1";
}
